import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { SwitcherSourceProvider } from 'tabby-switcher'

import { EditWorkspaceModalComponent } from './components/editWorkspaceModal.component'
import { ParkedTabsModalComponent } from './components/parkedTabsModal.component'
import { SaveWorkspaceModalComponent } from './components/saveWorkspaceModal.component'
import { WorkspacesSettingsTabComponent } from './components/workspacesSettingsTab.component'

import { WorkspacesCommandProvider } from './commands'
import { WorkspacesConfigProvider } from './config'
import { WorkspacesHotkeyProvider } from './hotkeys'
import { WorkspacesSettingsTabProvider } from './settings'
import { ParkedSwitcherSource, WorkspaceSwitcherSource } from './switcher'
import { ParkedTabsService } from './services/parkedTabs.service'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: WorkspacesConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: WorkspacesHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: WorkspacesCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: WorkspacesSettingsTabProvider, multi: true },
        { provide: SwitcherSourceProvider, useClass: ParkedSwitcherSource, multi: true },
        { provide: SwitcherSourceProvider, useClass: WorkspaceSwitcherSource, multi: true },
    ],
    declarations: [
        EditWorkspaceModalComponent,
        ParkedTabsModalComponent,
        SaveWorkspaceModalComponent,
        WorkspacesSettingsTabComponent,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class WorkspacesModule {
    constructor (parked: ParkedTabsService) {
        // Parked tabs remembered from the last run must be listed (and, if asked for, started)
        // at start-up, not when something first happens to ask for the service
        parked.start()
    }
}

export { ParkedTabsService }
export { WorkspacesService } from './services/workspaces.service'
export { SavedWorkspace } from './model/workspaces'
export { ParkedRecord } from './model/parked'
