import { Injectable } from '@angular/core'
import { Observable } from 'rxjs'
import { AppService, BaseTabComponent, SplitTabComponent, TranslateService } from 'tabby-core'
import { SwitcherItem, SwitcherSourceProvider } from '../api'
import { profileHost } from '../profileMeta'
import { ProfileMetaService } from '../services/profileMeta.service'
import { TabTrackerService } from '../services/tabTracker.service'

/** Open tabs, and every pane of tabs that are split */
@Injectable({ providedIn: 'root' })
export class TabsSwitcherSource extends SwitcherSourceProvider {
    changed$: Observable<void>
    private ids = new WeakMap<BaseTabComponent, number>()
    private nextId = 1

    private constructor (
        private app: AppService,
        private tracker: TabTrackerService,
        private meta: ProfileMetaService,
        private translate: TranslateService,
    ) {
        super()
        this.changed$ = this.tracker.changed$
    }

    refresh (): void {
        this.tracker.refreshAll()
    }

    getItems (): SwitcherItem[] {
        const items: SwitcherItem[] = []
        for (const top of this.app.tabs) {
            if (top instanceof SplitTabComponent) {
                const panes = top.getAllTabs()
                for (const pane of panes) {
                    items.push(this.itemFor(pane, top, panes.length > 1))
                }
            } else {
                items.push(this.itemFor(top, null, false))
            }
        }
        return items
    }

    /** Id of the row of the pane that has the focus right now */
    getCurrentId (): string|undefined {
        let tab = this.app.activeTab
        if (tab instanceof SplitTabComponent) {
            tab = tab.getFocusedTab()
        }
        return tab ? this.idFor(tab) : undefined
    }

    private idFor (tab: BaseTabComponent): string {
        let id = this.ids.get(tab)
        if (!id) {
            id = this.nextId++
            this.ids.set(tab, id)
        }
        return `tab:${id}`
    }

    private itemFor (tab: BaseTabComponent, parent: SplitTabComponent|null, isPane: boolean): SwitcherItem {
        const tracked = this.tracker.get(tab)
        const profile = tracked?.tab.profile
        // A tab renamed by the user is known by that name, whatever runs inside
        const parentTitle = parent?.customTitle ?? ''
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        const title = (isPane ? '' : parentTitle) || tab.customTitle || tab.title || profile?.name || parent?.title || ''

        const detail: string[] = []
        if (tracked?.process) {
            detail.push(tracked.process)
        }
        if (profile?.name && profile.name !== title) {
            detail.push(profile.name)
        }
        if (isPane && parentTitle) {
            detail.push(this.translate.instant('in {tab}', { tab: parentTitle }))
        }

        return {
            id: this.idFor(tab),
            type: isPane ? 'pane' : 'tab',
            title,
            host: profile ? profileHost(profile) : undefined,
            cwd: tracked?.cwd ?? undefined,
            detail: detail.join(' · ') || undefined,
            keywords: profile ? [profile.type, ...this.meta.get(profile.id).tags] : undefined,
            icon: tab.icon ?? parent?.icon ?? profile?.icon ?? undefined,
            color: tab.color ?? parent?.color ?? undefined,
            lastActivity: tracked?.lastActivity,
            isOpen: true,
            profileId: profile?.id ? profile.id : undefined,
            activate: () => this.tracker.focus(tab),
        }
    }
}
