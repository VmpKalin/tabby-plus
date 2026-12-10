/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider, TabRecoveryProvider } from 'tabby-core'
import { SwitcherSourceProvider } from 'tabby-switcher'

import { TmuxSessionsTabComponent } from './components/tmuxSessionsTab.component'
import { TmuxCommandProvider } from './commands'
import { TmuxConfigProvider } from './config'
import { TmuxHotkeyProvider } from './hotkeys'
import { TmuxRecoveryProvider } from './recoveryProvider'
import { TmuxSwitcherSource } from './switcher'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: TmuxConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: TmuxHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: TmuxCommandProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: TmuxRecoveryProvider, multi: true },
        { provide: SwitcherSourceProvider, useExisting: TmuxSwitcherSource, multi: true },
    ],
    declarations: [
        TmuxSessionsTabComponent,
    ],
})
export default class TmuxModule { }

export { TmuxService, TmuxHost, TmuxHostState } from './services/tmux.service'
export { TmuxSessionsTabComponent }
export { TmuxSessionInfo, TmuxListResult, TmuxListStatus } from './tmux'
