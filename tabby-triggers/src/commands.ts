import { Injectable } from '@angular/core'
import { Command, CommandContext, CommandProvider, TranslateService } from 'tabby-core'

import { TriggersService } from './services/triggers.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TriggersCommandProvider extends CommandProvider {
    constructor (
        private triggers: TriggersService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const commands: Command[] = [{
            id: 'triggers:settings',
            group: 'triggers',
            label: this.translate.instant('Trigger settings'),
            weight: 40,
            // Command palette and hotkey only
            locations: [],
            hotkey: 'triggers-settings',
            run: async () => this.triggers.openSettings(),
        }]

        // The pane that was asked about; a split tab itself is not a terminal
        const tab = context.tab
        const watcher = this.triggers.watcherFor(tab)
        if (tab && watcher) {
            commands.push({
                id: 'triggers:toggle',
                group: 'triggers',
                label: this.translate.instant(watcher.enabled ? 'Turn triggers off in this terminal' : 'Turn triggers on in this terminal'),
                weight: 41,
                locations: [],
                hotkey: 'triggers-toggle',
                run: async () => this.triggers.toggle(watcher.tab),
            }, {
                id: 'triggers:clear-highlights',
                group: 'triggers',
                label: this.translate.instant('Clear trigger highlights in this terminal'),
                weight: 42,
                locations: [],
                hotkey: 'triggers-clear-highlights',
                run: async () => this.triggers.clearHighlights(watcher.tab),
            })
        }
        return commands
    }
}
