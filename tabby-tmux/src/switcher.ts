import { Injectable } from '@angular/core'
import { Observable } from 'rxjs'
import { NotificationsService } from 'tabby-core'
import { SwitcherItem, SwitcherSourceProvider } from 'tabby-switcher'
import { TmuxService } from './services/tmux.service'
import { describeTmuxSession } from './tmux'

/** tmux sessions of the connected hosts as rows of the global switcher */
@Injectable({ providedIn: 'root' })
export class TmuxSwitcherSource extends SwitcherSourceProvider {
    changed$: Observable<void>

    constructor (
        private tmux: TmuxService,
        private notifications: NotificationsService,
    ) {
        super()
        this.changed$ = tmux.changed$
    }

    /** Synchronous, from the cache `refresh()` fills in the background */
    getItems (): SwitcherItem[] {
        const items: SwitcherItem[] = []
        for (const state of this.tmux.getStates()) {
            for (const session of state.sessions) {
                items.push({
                    id: `tmux:${state.host.id}:${session.name}`,
                    type: 'tmux',
                    typeLabel: 'tmux',
                    title: session.name,
                    host: state.host.label,
                    detail: describeTmuxSession(session),
                    keywords: ['tmux', ...state.host.detail ? [state.host.detail] : []],
                    icon: 'fas fa-layer-group',
                    lastActivity: session.lastActivity || undefined,
                    isOpen: this.tmux.isAttachedInTab(state.host.id, session.name),
                    activate: async () => {
                        try {
                            await this.tmux.attach(state.host.id, session.name)
                        } catch (error) {
                            // The cache can be up to one poll interval old, e.g. the host's tab was just closed
                            this.notifications.error(`tmux: ${error.message}`)
                        }
                    },
                })
            }
        }
        return items
    }

    /** An automatic refresh: skipped when background polling is off, and for hosts without tmux */
    refresh (): void {
        this.tmux.refresh()
    }
}
