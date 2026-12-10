/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { SnippetsConfigProvider } from './config'
import { SnippetsHotkeyProvider } from './hotkeys'
import { SnippetsCommandProvider } from './commands'
import { SnippetsSettingsTabProvider } from './settings'
import { SnippetPickerModalComponent } from './components/snippetPickerModal.component'
import { SnippetVariablesModalComponent } from './components/snippetVariablesModal.component'
import { EditSnippetModalComponent } from './components/editSnippetModal.component'
import { SnippetsSettingsTabComponent } from './components/snippetsSettingsTab.component'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SnippetsConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: SnippetsHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: SnippetsCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SnippetsSettingsTabProvider, multi: true },
    ],
    declarations: [
        SnippetPickerModalComponent,
        SnippetVariablesModalComponent,
        EditSnippetModalComponent,
        SnippetsSettingsTabComponent,
    ],
})
export default class SnippetsModule { }

export { SnippetsService } from './services/snippets.service'
export { Snippet, SnippetScope, SnippetAction } from './core/model'
