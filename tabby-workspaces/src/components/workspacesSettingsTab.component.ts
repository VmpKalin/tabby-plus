import { Component, HostBinding } from '@angular/core'
import { BaseComponent, ConfigService } from 'tabby-core'

import { SavedWorkspace } from '../model/workspaces'
import { ParkedTabsService } from '../services/parkedTabs.service'
import { WorkspacesService } from '../services/workspaces.service'
import { WorkspacesUIService } from '../services/workspacesUI.service'

interface Row {
    workspace: SavedWorkspace
    description: string
    isOpen: boolean
}

/** @hidden */
@Component({
    templateUrl: './workspacesSettingsTab.component.pug',
})
export class WorkspacesSettingsTabComponent extends BaseComponent {
    rows: Row[] = []

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        public parked: ParkedTabsService,
        private workspaces: WorkspacesService,
        private ui: WorkspacesUIService,
    ) {
        super()
        this.refresh()
        this.subscribeUntilDestroyed(this.workspaces.changed$, () => this.refresh())
    }

    refresh (): void {
        this.rows = this.workspaces.list().map(workspace => ({
            workspace,
            description: this.ui.describe(workspace),
            isOpen: this.workspaces.isOpen(workspace.id),
        }))
    }

    trackRow (_index: number, row: Row): string {
        return row.workspace.id
    }

    saveCurrent (): void {
        this.ui.saveWorkspace()
    }

    open (workspace: SavedWorkspace): void {
        this.workspaces.open(workspace.id)
    }

    edit (workspace: SavedWorkspace): void {
        this.ui.editWorkspace(workspace)
    }

    overwrite (workspace: SavedWorkspace): void {
        this.ui.overwriteWorkspace(workspace)
    }

    delete (workspace: SavedWorkspace): void {
        this.ui.deleteWorkspace(workspace)
    }

    showParked (): void {
        this.ui.showParkedTabs()
    }
}
