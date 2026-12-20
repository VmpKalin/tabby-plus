/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { TerminalDecorator } from 'tabby-terminal'

import { SessionLogCommandProvider } from './commands'
import { SessionLogSettingsTabComponent } from './components/sessionLogSettingsTab.component'
import { SessionLogConfigProvider } from './config'
import { SessionLogDecorator } from './decorator'
import { SessionLogHotkeyProvider } from './hotkeys'
import { SessionLogSettingsTabProvider } from './settings'

import './indicator.scss'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SessionLogConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: SessionLogHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: SessionLogCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SessionLogSettingsTabProvider, multi: true },
        { provide: TerminalDecorator, useClass: SessionLogDecorator, multi: true },
    ],
    declarations: [
        SessionLogSettingsTabComponent,
    ],
})
export default class SessionLogModule { }

export { SessionLogService } from './services/sessionLog.service'
export { LogFormat } from './recording'
export { AutoRecordRule, AutoRecordRuleType } from './model/rules'
