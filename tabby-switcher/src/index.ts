/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCorePlugin, { CLIHandler, CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'

import { SwitcherSourceProvider } from './api'
import { SSHTargetCLIHandler } from './cli'
import { SwitcherCommandProvider } from './commands'
import { SwitcherConfigProvider } from './config'
import { SwitcherHotkeyProvider } from './hotkeys'
import { ProfileMetaModalComponent } from './components/profileMetaModal.component'
import { SwitcherModalComponent } from './components/switcherModal.component'
import { RecentsService } from './services/recents.service'
import { TabTrackerService } from './services/tabTracker.service'
import { FoldersSwitcherSource } from './sources/folders.source'
import { HostsSwitcherSource } from './sources/hosts.source'
import { TabsSwitcherSource } from './sources/tabs.source'

@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCorePlugin,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SwitcherConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: SwitcherHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: SwitcherCommandProvider, multi: true },
        { provide: CLIHandler, useClass: SSHTargetCLIHandler, multi: true },
        { provide: SwitcherSourceProvider, useExisting: TabsSwitcherSource, multi: true },
        { provide: SwitcherSourceProvider, useExisting: HostsSwitcherSource, multi: true },
        { provide: SwitcherSourceProvider, useExisting: FoldersSwitcherSource, multi: true },
    ],
    declarations: [
        ProfileMetaModalComponent,
        SwitcherModalComponent,
    ],
})
export default class SwitcherModule {
    // Injected so that tab activity and working directories are tracked from startup on,
    // not only after the switcher was first opened
    // eslint-disable-next-line @typescript-eslint/no-useless-constructor, @typescript-eslint/no-empty-function
    constructor (_tracker: TabTrackerService, _recents: RecentsService, _hosts: HostsSwitcherSource) { }
}

export * from './api'
export { SwitcherService } from './services/switcher.service'
export { ProfileMetaService } from './services/profileMeta.service'
export { TabTrackerService, TrackedTab } from './services/tabTracker.service'
export { ProfileMeta } from './profileMeta'
export { RankableItem, RankedItem, rankItems, formatRelativeTime } from './ranking'
