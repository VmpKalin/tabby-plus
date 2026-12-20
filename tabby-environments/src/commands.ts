import { Injectable } from '@angular/core'
import { Command, CommandContext, CommandLocation, CommandProvider, SplitTabComponent, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { EnvironmentsService } from './services/environments.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class EnvironmentsCommandProvider extends CommandProvider {
    constructor (
        private environments: EnvironmentsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const tab = context.tab
        const run = (terminals: BaseTerminalTabComponent<any>[]) => async () => {
            // Not awaited: CommandService runs commands one after another, and this one
            // lasts for as long as the picker stays open
            this.environments.pickEnvironment(terminals).catch(error => console.error('Environments:', error))
        }

        // The tab's own menu: every terminal in the tab, like the tab colour
        if (tab instanceof SplitTabComponent) {
            const terminals = tab.getAllTabs().filter((x): x is BaseTerminalTabComponent<any> => x instanceof BaseTerminalTabComponent)
            if (!terminals.length) {
                return []
            }
            return [{
                id: 'environments:set-tab',
                group: 'environments',
                label: this.translate.instant('Set environment for this tab…'),
                weight: 6,
                locations: [CommandLocation.TabHeaderMenu],
                run: run(terminals),
            }]
        }

        // A pane's menu and the hotkey: that terminal only
        if (tab instanceof BaseTerminalTabComponent) {
            return [{
                id: 'environments:set',
                group: 'environments',
                label: this.translate.instant('Set environment for this terminal…'),
                weight: 6,
                locations: tab.parent ? [CommandLocation.TabBodyMenu] : [CommandLocation.TabBodyMenu, CommandLocation.TabHeaderMenu],
                hotkey: 'environments-set',
                run: run([tab]),
            }]
        }
        return []
    }
}
