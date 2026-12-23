/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { LocalShellHook } from 'tabby-local'
import { TerminalDecorator } from 'tabby-terminal'

import { BlocksCommandProvider } from './commands'
import { BlocksSettingsTabComponent } from './components/blocksSettingsTab.component'
import { BlockViewerTabComponent } from './components/blockViewerTab.component'
import { BlocksDiffViewComponent } from './components/views/diffView.component'
import { BlocksHttpViewComponent } from './components/views/httpView.component'
import { BlocksJsonViewComponent } from './components/views/jsonView.component'
import { BlocksLogViewComponent } from './components/views/logView.component'
import { BlocksMarkdownViewComponent } from './components/views/markdownView.component'
import { BlocksPlainViewComponent } from './components/views/plainView.component'
import { BlocksTableViewComponent } from './components/views/tableView.component'
import { BlocksConfigProvider } from './config'
import { BlocksDecorator } from './decorator'
import { BlocksHotkeyProvider } from './hotkeys'
import { BlocksSettingsTabProvider } from './settings'
import { BlocksShellHook } from './shellHook'

import './styles.scss'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: BlocksConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: BlocksHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: BlocksCommandProvider, multi: true },
        { provide: SettingsTabProvider, useClass: BlocksSettingsTabProvider, multi: true },
        { provide: TerminalDecorator, useClass: BlocksDecorator, multi: true },
        { provide: LocalShellHook, useClass: BlocksShellHook, multi: true },
    ],
    declarations: [
        BlocksSettingsTabComponent,
        BlockViewerTabComponent,
        BlocksDiffViewComponent,
        BlocksHttpViewComponent,
        BlocksJsonViewComponent,
        BlocksLogViewComponent,
        BlocksMarkdownViewComponent,
        BlocksPlainViewComponent,
        BlocksTableViewComponent,
    ],
})
export default class BlocksModule { }

export { BlocksService } from './services/blocks.service'
export { BlockTracker, TrackedBlock, BlockStatus, FinishedBlock, BlockSnapshot } from './tracker'
export { OutputType, Classification } from './model/classify'
export { BlockRecord, BlockState } from './model/osc133'
