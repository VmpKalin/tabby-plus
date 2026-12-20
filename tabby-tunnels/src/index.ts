/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import SSHModule from 'tabby-ssh'

import { TunnelsCommandProvider } from './commands'
import { EditTunnelModalComponent } from './components/editTunnelModal.component'
import { TunnelAuthModalComponent } from './components/tunnelAuthModal.component'
import { TunnelsListComponent } from './components/tunnelsList.component'
import { TunnelsModalComponent } from './components/tunnelsModal.component'
import { TunnelsSettingsTabComponent } from './components/tunnelsSettingsTab.component'
import { TunnelsConfigProvider } from './config'
import { TunnelsHotkeyProvider } from './hotkeys'
import { TunnelsService } from './services/tunnels.service'
import { TunnelsSettingsTabProvider } from './settings'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
        // For <keyboard-interactive-auth-panel>, the server's own login questions
        SSHModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: TunnelsConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: TunnelsHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: TunnelsCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: TunnelsSettingsTabProvider, multi: true },
    ],
    declarations: [
        EditTunnelModalComponent,
        TunnelAuthModalComponent,
        TunnelsListComponent,
        TunnelsModalComponent,
        TunnelsSettingsTabComponent,
    ],
})
export default class TunnelsModule {
    constructor (tunnels: TunnelsService) {
        tunnels.init()
    }
}

export { TunnelsService, TunnelView } from './services/tunnels.service'
export { Tunnel, TunnelType } from './model/tunnel'
export { TunnelState, TunnelPhase } from './model/state'
