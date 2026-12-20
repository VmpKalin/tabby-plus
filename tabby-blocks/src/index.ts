/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { TerminalDecorator } from 'tabby-terminal'

import { BlocksCommandProvider } from './commands'
import { BlocksSettingsTabComponent } from './components/blocksSettingsTab.component'
import { BlocksConfigProvider } from './config'
import { BlocksDecorator } from './decorator'
import { BlocksHotkeyProvider } from './hotkeys'
import { BlocksSettingsTabProvider } from './settings'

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
    ],
    declarations: [
        BlocksSettingsTabComponent,
    ],
})
export default class BlocksModule { }

export { BlocksService } from './services/blocks.service'
export { BlockTracker, TrackedBlock, BlockStatus, FinishedBlock } from './tracker'
export { BlockRecord, BlockState } from './model/osc133'
