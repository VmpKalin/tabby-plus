/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { QuickSelectConfigProvider } from './config'
import { QuickSelectHotkeyProvider } from './hotkeys'
import { QuickSelectCommandProvider } from './commands'
import { QuickSelectSettingsTabProvider } from './settings'
import { QuickSelectSettingsTabComponent } from './components/quickSelectSettingsTab.component'

import './quickselect.scss'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: QuickSelectConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: QuickSelectHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: QuickSelectCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: QuickSelectSettingsTabProvider, multi: true },
    ],
    declarations: [
        QuickSelectSettingsTabComponent,
    ],
})
export default class QuickSelectModule { }

export { QuickSelectService, QuickSelectMode } from './services/quickSelect.service'
