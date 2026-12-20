/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { TerminalDecorator } from 'tabby-terminal'

import { EnvironmentsCommandProvider } from './commands'
import { EnvironmentsSettingsTabComponent } from './components/environmentsSettingsTab.component'
import { EnvironmentsConfigProvider } from './config'
import { EnvironmentsDecorator } from './decorator'
import { EnvironmentsHotkeyProvider } from './hotkeys'
import { EnvironmentsSettingsTabProvider } from './settings'
import { EnvironmentsTerminalsService } from './services/terminals.service'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: EnvironmentsConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: EnvironmentsHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: EnvironmentsCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: EnvironmentsSettingsTabProvider, multi: true },
        { provide: TerminalDecorator, useExisting: EnvironmentsDecorator, multi: true },
    ],
    declarations: [
        EnvironmentsSettingsTabComponent,
    ],
})
export default class EnvironmentsModule {
    // From the start of the app, not from the first terminal shown: background tabs are guarded too
    constructor (terminals: EnvironmentsTerminalsService) {
        terminals.start()
    }
}

export { EnvironmentsService } from './services/environments.service'
export { Environment, EnvironmentRule, ConfirmMode } from './model/environments'
