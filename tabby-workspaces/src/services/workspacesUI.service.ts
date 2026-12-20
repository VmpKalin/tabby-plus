import { Injectable } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { AppService, NotificationsService, PlatformService, SelectorOption, SelectorService, TranslateService } from 'tabby-core'

import { describeToken } from '../model/tokens'
import { SavedWorkspace, countCommands, countPanes, findByName, uniqueName } from '../model/workspaces'
import { EditWorkspaceModalComponent } from '../components/editWorkspaceModal.component'
import { ParkedTabsModalComponent } from '../components/parkedTabsModal.component'
import { SaveWorkspaceModalComponent, SaveWorkspaceRequest } from '../components/saveWorkspaceModal.component'
import { WorkspacesService } from './workspaces.service'

/** The dialogs behind the commands and the settings tab */
@Injectable({ providedIn: 'root' })
export class WorkspacesUIService {
    private parkedListOpen = false

    constructor (
        private app: AppService,
        private ngbModal: NgbModal,
        private selector: SelectorService,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private workspaces: WorkspacesService,
    ) { }

    async showParkedTabs (): Promise<void> {
        if (this.parkedListOpen) {
            return
        }
        this.parkedListOpen = true
        try {
            await this.ngbModal.open(ParkedTabsModalComponent).result.catch(() => null)
        } finally {
            this.parkedListOpen = false
        }
    }

    async saveWorkspace (): Promise<void> {
        if (!this.app.tabs.length) {
            this.notifications.error(this.translate.instant('There are no open tabs to save'))
            return
        }
        const modal = this.ngbModal.open(SaveWorkspaceModalComponent)
        const instance: SaveWorkspaceModalComponent = modal.componentInstance
        instance.tabCount = this.app.tabs.length
        instance.hasActiveTab = !!this.app.activeTab
        const request: SaveWorkspaceRequest|null = await modal.result.catch(() => null)
        if (!request) {
            return
        }

        const captured = await this.workspaces.capture(request.scope, request.withCommands)
        let workspace = this.workspaces.build(request.name, captured.tabs)
        if (!workspace) {
            this.notifications.error(
                this.translate.instant('Nothing to save'),
                this.translate.instant('None of the tabs can be restored later'),
            )
            return
        }

        const existing = findByName(this.workspaces.list(), workspace.name)
        if (existing) {
            const choice = (await this.platform.showMessageBox({
                type: 'warning',
                message: this.translate.instant('A workspace named "{name}" already exists', existing),
                buttons: [
                    this.translate.instant('Overwrite'),
                    this.translate.instant('Keep both'),
                    this.translate.instant('Cancel'),
                ],
                defaultId: 2,
                cancelId: 2,
            })).response
            if (choice === 2) {
                return
            }
            if (choice === 0) {
                workspace = { ...workspace, id: existing.id, name: existing.name, createdAt: existing.createdAt }
            } else {
                workspace = { ...workspace, name: uniqueName(workspace.name, this.workspaces.list().map(x => x.name)) }
            }
        }

        if (request.withCommands) {
            // What was detected is only a process name: let the owner turn it into the real command line
            workspace = await this.openEditor(workspace)
            if (!workspace) {
                return
            }
        }

        await this.workspaces.save(workspace)
        this.notifications.info(
            this.translate.instant('Workspace "{name}" saved', workspace),
            captured.skipped
                ? this.translate.instant('{count} tabs cannot be restored and were left out', { count: captured.skipped })
                : undefined,
        )
    }

    async editWorkspace (workspace: SavedWorkspace): Promise<void> {
        const edited = await this.openEditor(workspace)
        if (edited) {
            await this.workspaces.save(edited)
        }
    }

    async overwriteWorkspace (workspace: SavedWorkspace): Promise<void> {
        if (!this.app.tabs.length) {
            this.notifications.error(this.translate.instant('There are no open tabs to save'))
            return
        }
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Replace "{name}" with the tabs that are open now?', workspace),
            detail: this.translate.instant('Start-up commands saved in it will be removed.'),
            buttons: [
                this.translate.instant('Overwrite'),
                this.translate.instant('Cancel'),
            ],
            defaultId: 1,
            cancelId: 1,
        })
        if (result.response !== 0) {
            return
        }
        const captured = await this.workspaces.capture('all', false)
        if (!captured.tabs.length) {
            this.notifications.error(
                this.translate.instant('Nothing to save'),
                this.translate.instant('None of the tabs can be restored later'),
            )
            return
        }
        await this.workspaces.overwrite(workspace.id, captured.tabs)
        this.notifications.info(this.translate.instant('Workspace "{name}" saved', workspace))
    }

    async deleteWorkspace (workspace: SavedWorkspace): Promise<void> {
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Delete "{name}"?', workspace),
            buttons: [
                this.translate.instant('Delete'),
                this.translate.instant('Keep'),
            ],
            defaultId: 1,
            cancelId: 1,
        })
        if (result.response === 0) {
            await this.workspaces.delete(workspace.id)
        }
    }

    async showWorkspaceSelector (): Promise<void> {
        if (this.selector.active) {
            return
        }
        const list = this.workspaces.list()
        if (!list.length) {
            this.notifications.info(
                this.translate.instant('No saved workspaces'),
                this.translate.instant('Use "Save workspace" to keep the current tabs under a name'),
            )
            return
        }
        const options: SelectorOption<void>[] = list.map(workspace => ({
            name: workspace.name,
            description: this.describe(workspace),
            icon: 'fas fa-layer-group',
            callback: () => this.workspaces.activate(workspace.id),
        }))
        await this.selector.show(this.translate.instant('Open workspace'), options).catch(() => null)
    }

    describe (workspace: SavedWorkspace): string {
        let summary: string = this.translate.instant('{tabs} tabs, {panes} panes', {
            tabs: workspace.tabs.length,
            panes: countPanes(workspace),
        })
        const commands = countCommands(workspace)
        if (commands) {
            summary += ', ' + this.translate.instant('runs {commands} command(s)', { commands })
        }
        const titles = workspace.tabs.map(x => describeToken(x).title).join(', ')
        return `${summary}: ${titles}`
    }

    private async openEditor (workspace: SavedWorkspace): Promise<SavedWorkspace|null> {
        const modal = this.ngbModal.open(EditWorkspaceModalComponent, { size: 'lg' })
        const instance: EditWorkspaceModalComponent = modal.componentInstance
        instance.workspace = workspace
        instance.takenNames = this.workspaces.list().filter(x => x.id !== workspace.id).map(x => x.name)
        return modal.result.catch(() => null)
    }
}
