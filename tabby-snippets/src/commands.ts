import { Injectable } from '@angular/core'
import { Command, CommandContext, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { SnippetsService } from './services/snippets.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SnippetsCommandProvider extends CommandProvider {
    constructor (
        private snippets: SnippetsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        // In the terminal's context menu the snippet goes to the pane that was right-clicked.
        // The toolbar button and the hotkey get the tab itself (or nothing) as context and
        // use the focused pane; they are always there so the picker, and from it the
        // settings, stay reachable.
        const terminal = context.tab instanceof BaseTerminalTabComponent ? context.tab : null
        const locations = [CommandLocation.LeftToolbar]
        if (terminal) {
            locations.push(CommandLocation.TabBodyMenu)
        }
        return [{
            id: 'snippets:show',
            group: 'snippets',
            label: this.translate.instant('Snippets…'),
            icon: require('./icons/snippets.svg'),
            weight: 12,
            locations,
            hotkey: 'snippets',
            run: async () => {
                // Not awaited: CommandService runs commands one after another, and this one
                // lasts for as long as its dialogs stay open
                this.snippets.showPicker(terminal).catch(error => console.error('Snippets:', error))
            },
        }]
    }
}
