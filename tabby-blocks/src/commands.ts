import { Injectable } from '@angular/core'
import { Command, CommandContext, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { BlocksService } from './services/blocks.service'

const MENU = 'blocks:menu'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class BlocksCommandProvider extends CommandProvider {
    constructor (
        private blocks: BlocksService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        // The terminal's context menu passes the pane that was clicked, hotkeys and the
        // command palette the focused one
        const terminal = context.tab instanceof BaseTerminalTabComponent ? context.tab : null
        if (!terminal) {
            return []
        }
        const prefix = this.translate.instant('Command blocks')
        const item = (id: string, label: string, weight: number, run: () => void): Command => ({
            id: `blocks:${id}`,
            label,
            fullLabel: `${prefix}: ${label}`,
            parent: MENU,
            group: 'blocks',
            weight,
            hotkey: `blocks-${id}`,
            locations: [CommandLocation.TabBodyMenu],
            run: async () => run(),
        })

        return [
            {
                id: MENU,
                label: prefix,
                group: 'blocks',
                weight: 13,
                locations: [CommandLocation.TabBodyMenu],
            },
            item('previous-prompt', this.translate.instant('Jump to the previous command'), 1, () => this.blocks.jump(terminal, 'previous')),
            item('next-prompt', this.translate.instant('Jump to the next command'), 2, () => this.blocks.jump(terminal, 'next')),
            item('copy-last-output', this.translate.instant('Copy the output of the last command'), 3, () => this.blocks.copyLastOutput(terminal)),
            item('copy-output', this.translate.instant('Copy the output of the selected command'), 4, () => this.blocks.copyOutput(terminal)),
            item('copy-command', this.translate.instant('Copy the selected command line'), 5, () => this.blocks.copyCommand(terminal)),
            item('select-block', this.translate.instant('Select the text of the command block'), 6, () => this.blocks.selectBlock(terminal)),
            item('open-rendered', this.translate.instant('Open rendered'), 6.5, () => this.blocks.openRendered(terminal)),
            {
                ...item('toggle-colours', this.translate.instant('Colour plain output'), 6.8, () => this.blocks.toggleColours()),
                checked: this.blocks.coloursEnabled,
            },
            {
                // No run(): shown greyed out in the menu, left out of the command palette
                id: 'blocks:status',
                label: this.blocks.isDetected(terminal)
                    ? this.translate.instant('Shell integration detected')
                    : this.translate.instant('Shell integration not detected'),
                parent: MENU,
                group: 'blocks',
                weight: 7,
                locations: [CommandLocation.TabBodyMenu],
            },
            {
                id: 'blocks:notify-when-quiet',
                label: this.translate.instant('Notify when this tab goes quiet'),
                // Next to "Notify when done" and "Notify on activity"
                group: 'core:process',
                weight: 0.03,
                checked: this.blocks.isQuietWatched(terminal),
                hotkey: 'blocks-notify-when-quiet',
                locations: [CommandLocation.TabBodyMenu, CommandLocation.TabHeaderMenu],
                run: async () => this.blocks.toggleQuietWatch(terminal),
            },
        ]
    }
}
