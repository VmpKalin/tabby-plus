import { Injectable } from '@angular/core'
import { Command, CommandContext, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { QuickSelectService } from './services/quickSelect.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class QuickSelectCommandProvider extends CommandProvider {
    constructor (
        private quickSelect: QuickSelectService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        // From the terminal's context menu the command is for the pane that was clicked;
        // the hotkey and the command palette use the focused pane
        const terminal = context.tab instanceof BaseTerminalTabComponent ? context.tab : null
        return [
            {
                id: 'quickselect:select',
                group: 'quickselect',
                label: this.translate.instant('Quick select'),
                fullLabel: this.translate.instant('Quick select: pick text on screen with the keyboard'),
                locations: terminal ? [CommandLocation.TabBodyMenu] : [],
                hotkey: 'quick-select',
                run: async () => this.quickSelect.toggle('select', terminal),
            },
            {
                id: 'quickselect:open',
                group: 'quickselect',
                label: this.translate.instant('Quick open'),
                fullLabel: this.translate.instant('Quick open: open a link on screen with the keyboard'),
                locations: [],
                hotkey: 'quick-open',
                run: async () => this.quickSelect.toggle('open', terminal),
            },
        ]
    }
}
