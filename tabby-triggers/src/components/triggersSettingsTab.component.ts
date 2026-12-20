import { Component, HostBinding } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { BaseComponent, ConfigService, NotificationsService, PlatformService, TranslateService } from 'tabby-core'

import { ImportError, mergeImport, parseImport, serializeTriggers } from '../model/importExport'
import { checkRegex } from '../model/regexSafety'
import { MAX_TRIGGERS, Trigger, newTrigger, resolveColor } from '../model/trigger'
import { TriggersService } from '../services/triggers.service'
import { EditTriggerModalComponent } from './editTriggerModal.component'

// A triggers file is a few kilobytes; anything this big was picked by mistake
const MAX_IMPORT_SIZE = 1024 * 1024

interface Row {
    trigger: Trigger
    /** Why it does not run, when its pattern is refused */
    error: string
    paused: boolean
    foreground: string|null
    background: string|null
}

/** @hidden */
@Component({
    templateUrl: './triggersSettingsTab.component.pug',
    styleUrls: ['./triggersSettingsTab.component.scss'],
})
export class TriggersSettingsTabComponent extends BaseComponent {
    triggers: Trigger[] = []
    rows: Row[] = []
    maxTriggers = MAX_TRIGGERS

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        private service: TriggersService,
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
        this.triggers = this.service.triggers
        this.rows = this.triggers.map(trigger => ({
            trigger,
            error: checkRegex(trigger.regex, trigger.caseInsensitive).issues.find(x => x.severity === 'error')?.message ?? '',
            paused: this.service.isPausedId(trigger.id),
            foreground: trigger.highlight.enabled ? resolveColor(trigger.highlight.foreground) : null,
            background: trigger.highlight.enabled ? resolveColor(trigger.highlight.background) : null,
        }))
    }

    async newTrigger (): Promise<void> {
        await this.edit(newTrigger(this.service.newId()), true)
    }

    async edit (trigger: Trigger, isNew = false): Promise<void> {
        const modal = this.ngbModal.open(EditTriggerModalComponent, { size: 'lg' })
        const instance: EditTriggerModalComponent = modal.componentInstance
        instance.trigger = JSON.parse(JSON.stringify(trigger))
        instance.isNew = isNew
        const result: Trigger|null = await modal.result.catch(() => null)
        if (!result) {
            return
        }
        const index = this.triggers.findIndex(x => x.id === result.id)
        const triggers = [...this.triggers]
        if (index === -1) {
            triggers.push(result)
        } else {
            triggers[index] = result
        }
        await this.service.save(triggers)
    }

    async setEnabled (trigger: Trigger, enabled: boolean): Promise<void> {
        await this.service.save(this.triggers.map(x => x.id === trigger.id ? { ...x, enabled } : x))
    }

    async duplicate (trigger: Trigger): Promise<void> {
        const copy: Trigger = {
            ...JSON.parse(JSON.stringify(trigger)),
            id: this.service.newId(),
            name: this.translate.instant('{name} (copy)', trigger),
        }
        const triggers = [...this.triggers]
        triggers.splice(triggers.findIndex(x => x.id === trigger.id) + 1, 0, copy)
        await this.service.save(triggers)
    }

    async remove (trigger: Trigger): Promise<void> {
        const answer = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Delete "{name}"?', { name: trigger.name || trigger.regex }),
            buttons: [
                this.translate.instant('Delete'),
                this.translate.instant('Keep'),
            ],
            defaultId: 1,
            cancelId: 1,
        })
        if (answer.response === 0) {
            await this.service.save(this.triggers.filter(x => x.id !== trigger.id))
        }
    }

    async move (trigger: Trigger, delta: -1|1): Promise<void> {
        const triggers = [...this.triggers]
        const index = triggers.findIndex(x => x.id === trigger.id)
        const target = index + delta
        if (index === -1 || target < 0 || target >= triggers.length) {
            return
        }
        [triggers[index], triggers[target]] = [triggers[target], triggers[index]]
        await this.service.save(triggers)
    }

    resume (trigger: Trigger): void {
        this.service.resume(trigger.id)
        this.refresh()
    }

    async exportTriggers (): Promise<void> {
        const data = Buffer.from(serializeTriggers(this.triggers), 'utf-8')
        const download = await this.platform.startDownload('triggers.json', 0o644, data.length)
        if (download) {
            await download.write(data)
            download.close()
        }
    }

    async importTriggers (): Promise<void> {
        const uploads = await this.platform.startUpload()
        if (!uploads.length) {
            return
        }
        const upload = uploads[0]
        try {
            if (upload.getSize() > MAX_IMPORT_SIZE) {
                throw new ImportError(this.translate.instant('The file is too large to be a triggers file'))
            }
            const text = Buffer.from(await upload.readAll()).toString('utf-8')
            const parsed = parseImport(text, () => this.service.newId())
            const result = mergeImport(this.triggers, parsed.triggers)
            await this.service.save(result.triggers)
            this.notifications.info(
                this.translate.instant('Imported {added} triggers, skipped {skipped} already present', result),
                parsed.rejected.length
                    ? `${this.translate.instant('Left out:')} ${parsed.rejected.slice(0, 5).join('; ')}`
                    : undefined,
            )
        } catch (error) {
            this.notifications.error(
                this.translate.instant('Could not import "{name}"', { name: upload.getName() }),
                error instanceof ImportError ? error.message : undefined,
            )
        } finally {
            upload.close()
        }
    }

    trackById (_index: number, row: Row): string {
        return row.trigger.id
    }
}
