import { Injectable } from '@angular/core'
import { Observable } from 'rxjs'
import { TranslateService } from 'tabby-core'
import { SwitcherItem, SwitcherSourceProvider } from 'tabby-switcher'

import { describeToken } from './model/tokens'
import { countCommands, countPanes } from './model/workspaces'
import { ParkedTabsService } from './services/parkedTabs.service'
import { WorkspacesService } from './services/workspaces.service'

/** Parked tabs in the global switcher; activating one unparks and focuses it */
@Injectable()
export class ParkedSwitcherSource extends SwitcherSourceProvider {
    changed$: Observable<void>

    constructor (
        private parked: ParkedTabsService,
        private translate: TranslateService,
    ) {
        super()
        this.changed$ = parked.changed$
    }

    getItems (): SwitcherItem[] {
        return this.parked.records.map(record => {
            const details: string[] = []
            if (record.processDone) {
                details.push(this.translate.instant('process finished'))
            } else if (record.hasActivity) {
                details.push(this.translate.instant('new output'))
            }
            if (!record.live) {
                details.push(this.translate.instant('not running'))
            }
            return {
                id: `parked:${record.id}`,
                type: 'parked',
                typeLabel: this.translate.instant('Parked'),
                title: record.title,
                host: record.host,
                cwd: record.cwd,
                detail: details.join(', ') || undefined,
                icon: 'fas fa-archive',
                lastActivity: record.lastActivity ?? record.parkedAt,
                isOpen: record.live,
                activate: async () => {
                    await this.parked.unpark(record.id)
                },
            }
        })
    }
}

/** Saved workspaces in the global switcher; activating one opens it or focuses its tabs */
@Injectable()
export class WorkspaceSwitcherSource extends SwitcherSourceProvider {
    changed$: Observable<void>

    constructor (
        private workspaces: WorkspacesService,
        private translate: TranslateService,
    ) {
        super()
        this.changed$ = workspaces.changed$
    }

    getItems (): SwitcherItem[] {
        return this.workspaces.list().map(workspace => {
            const tabs = workspace.tabs.map(describeToken)
            const commands = countCommands(workspace)
            let detail: string = this.translate.instant('{tabs} tabs, {panes} panes', {
                tabs: workspace.tabs.length,
                panes: countPanes(workspace),
            })
            if (commands) {
                // Opening it types these into shells, so it is said before the row is activated
                detail += ', ' + this.translate.instant('runs {commands} command(s)', { commands })
            }
            return {
                id: `workspace:${workspace.id}`,
                type: 'workspace',
                typeLabel: this.translate.instant('Workspace'),
                title: workspace.name,
                detail,
                keywords: [...new Set(tabs.flatMap(x => [x.title, x.host, x.cwd]).filter((x): x is string => !!x))],
                icon: 'fas fa-layer-group',
                lastActivity: workspace.updatedAt || undefined,
                isOpen: this.workspaces.isOpen(workspace.id),
                activate: () => this.workspaces.activate(workspace.id),
            }
        })
    }
}
