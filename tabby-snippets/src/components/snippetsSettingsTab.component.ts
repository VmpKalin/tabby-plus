import { Component, HostBinding } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { BaseComponent, ConfigService, NotificationsService, PlatformService, PromptModalComponent, TranslateService } from 'tabby-core'

import {
    Snippet, SnippetGroup, duplicateSnippet, groupNames, groupSnippets, moveGroup, moveSnippet,
    removeGroup, renameGroup, upsertSnippet,
} from '../core/model'
import { ImportError, mergeImport, parseImport, serializeSnippets } from '../core/importExport'
import { isScoped } from '../core/scope'
import { searchSnippets } from '../core/search'
import { SnippetsService } from '../services/snippets.service'
import { EditSnippetModalComponent } from './editSnippetModal.component'

// A snippets file is a few kilobytes; anything this big was picked by mistake
const MAX_IMPORT_SIZE = 5 * 1024 * 1024

/** @hidden */
@Component({
    templateUrl: './snippetsSettingsTab.component.pug',
    styleUrls: ['./snippetsSettingsTab.component.scss'],
})
export class SnippetsSettingsTabComponent extends BaseComponent {
    snippets: Snippet[] = []
    groups: string[] = []
    visibleGroups: SnippetGroup[] = []
    filter = ''

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        private service: SnippetsService,
        private ngbModal: NgbModal,
        private notifications: NotificationsService,
        private platform: PlatformService,
        private translate: TranslateService,
    ) {
        super()
        this.subscribeUntilDestroyed(config.changed$, () => this.refresh())
        this.refresh()
    }

    refresh (): void {
        this.snippets = this.service.snippets
        this.groups = groupNames(this.snippets, this.service.groups)
        this.onFilterChange()
    }

    onFilterChange (): void {
        const all = groupSnippets(this.snippets, this.groups)
        if (!this.filter.trim()) {
            // The ungrouped bucket is only worth a header when there is something in it
            this.visibleGroups = all.filter(x => x.name || x.snippets.length)
            return
        }
        const found = new Set(searchSnippets(this.snippets, this.filter, null, { scopeMode: 'rank' }).map(x => x.snippet.id))
        this.visibleGroups = all
            .map(x => ({ name: x.name, snippets: x.snippets.filter(s => found.has(s.id)) }))
            .filter(x => x.snippets.length)
    }

    get filtering (): boolean {
        return !!this.filter.trim()
    }

    isScoped (snippet: Snippet): boolean {
        return isScoped(snippet)
    }

    oneLine (command: string): string {
        return command.trim().replace(/\s*[\r\n]+\s*/g, ' ⏎ ')
    }

    async newSnippet (group = ''): Promise<void> {
        await this.editSnippet({ id: this.service.newId(), name: '', command: '', group }, true)
    }

    async editSnippet (snippet: Snippet, isNew = false): Promise<void> {
        const modal = this.ngbModal.open(EditSnippetModalComponent, { size: 'lg' })
        const instance: EditSnippetModalComponent = modal.componentInstance
        instance.snippet = JSON.parse(JSON.stringify(snippet))
        instance.groups = this.groups
        instance.isNew = isNew
        const result: Snippet|null = await modal.result.catch(() => null)
        if (result) {
            await this.service.save(upsertSnippet(this.snippets, result), this.groups)
        }
    }

    async duplicate (snippet: Snippet): Promise<void> {
        const name = this.translate.instant('{name} (copy)', snippet)
        await this.service.save(duplicateSnippet(this.snippets, snippet.id, this.service.newId(), name), this.groups)
    }

    async deleteSnippet (snippet: Snippet): Promise<void> {
        if (await this.confirm(this.translate.instant('Delete "{name}"?', snippet))) {
            await this.service.save(this.snippets.filter(x => x.id !== snippet.id), this.groups)
        }
    }

    async move (snippet: Snippet, delta: -1|1): Promise<void> {
        await this.service.save(moveSnippet(this.snippets, snippet.id, delta), this.groups)
    }

    async newGroup (): Promise<void> {
        const name = await this.promptForName(this.translate.instant('New group name'), '')
        if (name && !this.groups.includes(name)) {
            await this.service.save(this.snippets, [...this.groups, name])
        }
    }

    async renameGroup (group: SnippetGroup): Promise<void> {
        const name = await this.promptForName(this.translate.instant('New group name'), group.name)
        if (name && name !== group.name) {
            const result = renameGroup(this.snippets, this.groups, group.name, name)
            await this.service.save(result.snippets, result.groups)
        }
    }

    async deleteGroup (group: SnippetGroup): Promise<void> {
        const count = this.snippets.filter(x => x.group === group.name).length
        const detail = count ? this.translate.instant('Its snippets are kept and become ungrouped.') : undefined
        if (await this.confirm(this.translate.instant('Delete group "{name}"?', group), detail)) {
            const result = removeGroup(this.snippets, this.groups, group.name)
            await this.service.save(result.snippets, result.groups)
        }
    }

    async moveGroup (group: SnippetGroup, delta: -1|1): Promise<void> {
        await this.service.save(this.snippets, moveGroup(this.snippets, this.groups, group.name, delta))
    }

    async exportSnippets (): Promise<void> {
        const data = Buffer.from(serializeSnippets(this.snippets, this.groups), 'utf-8')
        const download = await this.platform.startDownload('snippets.json', 0o644, data.length)
        if (download) {
            await download.write(data)
            download.close()
        }
    }

    async importSnippets (): Promise<void> {
        const uploads = await this.platform.startUpload()
        if (!uploads.length) {
            return
        }
        const upload = uploads[0]
        try {
            if (upload.getSize() > MAX_IMPORT_SIZE) {
                throw new ImportError(this.translate.instant('The file is too large to be a snippets file'))
            }
            const text = Buffer.from(await upload.readAll()).toString('utf-8')
            const result = mergeImport(this.snippets, this.groups, parseImport(text), () => this.service.newId())
            await this.service.save(result.snippets, result.groups)
            this.notifications.info(this.translate.instant('Imported {added} snippets, skipped {skipped} already present', result))
        } catch (error) {
            this.notifications.error(
                this.translate.instant('Could not import "{name}"', { name: upload.getName() }),
                error instanceof Error ? error.message : undefined,
            )
        } finally {
            upload.close()
        }
    }

    private async promptForName (prompt: string, value: string): Promise<string> {
        const modal = this.ngbModal.open(PromptModalComponent)
        modal.componentInstance.prompt = prompt
        modal.componentInstance.value = value
        const result = await modal.result.catch(() => null)
        return (result?.value ?? '').trim()
    }

    private async confirm (message: string, detail?: string): Promise<boolean> {
        return (await this.platform.showMessageBox({
            type: 'warning',
            message,
            ...detail ? { detail } : {},
            buttons: [
                this.translate.instant('Delete'),
                this.translate.instant('Keep'),
            ],
            defaultId: 1,
            cancelId: 1,
        })).response === 0
    }
}
