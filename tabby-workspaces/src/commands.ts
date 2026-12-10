import { Injectable } from '@angular/core'
import { Command, CommandContext, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'

import { ParkedTabsService } from './services/parkedTabs.service'
import { WorkspacesUIService } from './services/workspacesUI.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class WorkspacesCommandProvider extends CommandProvider {
    constructor (
        private parked: ParkedTabsService,
        private ui: WorkspacesUIService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const parked = this.parked
        const translate = this.translate
        // Commands run one after another and a failed one poisons the queue, so dialogs that
        // stay open for a while are started without being waited for
        const detached = (action: () => Promise<unknown>) => async () => {
            action().catch(error => console.error('Workspaces command failed:', error))
        }
        const commands: Command[] = [
            {
                id: 'workspaces:parked-tabs',
                // The toolbar reads its buttons once at start-up and keeps the objects, so the
                // count badge and tooltip have to be live properties rather than values
                get label (): string {
                    return parked.summary.count
                        ? translate.instant('Parked tabs ({count})', parked.summary)
                        : translate.instant('Parked tabs')
                },
                get icon (): string {
                    return parked.toolbarIcon
                },
                locations: [CommandLocation.LeftToolbar],
                weight: 13,
                hotkey: 'parked-tabs',
                run: detached(() => this.ui.showParkedTabs()),
            },
            {
                id: 'workspaces:save-workspace',
                label: this.translate.instant('Save workspace…'),
                locations: [],
                hotkey: 'save-workspace',
                run: detached(() => this.ui.saveWorkspace()),
            },
            {
                id: 'workspaces:open-workspace',
                label: this.translate.instant('Open workspace…'),
                locations: [CommandLocation.StartPage],
                weight: 14,
                hotkey: 'open-workspace',
                run: detached(() => this.ui.showWorkspaceSelector()),
            },
        ]

        const lastParked = this.parked.records.slice(-1).pop()
        commands.push({
            id: 'workspaces:unpark-tab',
            label: this.translate.instant('Unpark the last parked tab'),
            locations: [],
            hotkey: 'unpark-tab',
            run: lastParked ? detached(() => this.parked.unpark(lastParked.id)) : undefined,
        })
        if (this.parked.records.length) {
            commands.push({
                id: 'workspaces:unpark-all',
                label: this.translate.instant('Unpark all tabs'),
                locations: [],
                run: detached(() => this.parked.unparkAll()),
            })
        }

        const tab = context.tab
        if (tab && this.parked.canPark(tab)) {
            commands.push({
                id: 'workspaces:park-tab',
                label: this.translate.instant('Park tab'),
                locations: [CommandLocation.TabHeaderMenu],
                group: 'workspaces:park',
                weight: 98,
                hotkey: 'park-tab',
                run: async () => this.parked.park(tab),
            })
        }

        return commands
    }
}
