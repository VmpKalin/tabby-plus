/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { TerminalDecorator } from 'tabby-terminal'

import { TriggersConfigProvider } from './config'
import { TriggersHotkeyProvider } from './hotkeys'
import { TriggersCommandProvider } from './commands'
import { TriggersSettingsTabProvider } from './settings'
import { TriggersDecorator } from './decorator'
import { TriggersSettingsTabComponent } from './components/triggersSettingsTab.component'
import { EditTriggerModalComponent } from './components/editTriggerModal.component'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: TriggersConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: TriggersHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: TriggersCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: TriggersSettingsTabProvider, multi: true },
        { provide: TerminalDecorator, useClass: TriggersDecorator, multi: true },
    ],
    declarations: [
        TriggersSettingsTabComponent,
        EditTriggerModalComponent,
    ],
})
export default class TriggersModule { }

export { TriggersService } from './services/triggers.service'
export { Trigger, TriggerScope, TriggerHighlight, TriggerNotification } from './model/trigger'
