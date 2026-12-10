import { Injectable } from '@angular/core'
import { Observable, Subject, Subscription, debounceTime, first } from 'rxjs'
import { AppService, BaseTabComponent, SplitTabComponent } from 'tabby-core'
import { BaseTerminalTabComponent, BaseTerminalProfile } from 'tabby-terminal'

/** What the switcher knows about a terminal tab without asking it */
export interface TrackedTab {
    tab: BaseTerminalTabComponent<BaseTerminalProfile>
    cwd: string|null
    process: string|null
    /** Epoch milliseconds of the last output or input */
    lastActivity: number
}

interface Entry extends TrackedTab {
    subscriptions: Subscription[]
    refreshedAt: number
    refreshing: boolean
    refreshTimer: any
}

/** Several triggers in a row (focus + title change + switcher open) cause one refresh */
const REFRESH_DELAY = 300
const MIN_REFRESH_INTERVAL = 2000
/** Asking 50 tabs for their process tree at once would stall the main process */
const REFRESH_CONCURRENCY = 4

/**
 * Keeps the working directory, foreground process and last-activity time of every terminal
 * tab and pane in a cache, because asking a tab for the first two is asynchronous and the
 * switcher has to build its list synchronously.
 */
@Injectable({ providedIn: 'root' })
export class TabTrackerService {
    private entries = new Map<BaseTabComponent, Entry>()
    private trackedSplits = new WeakSet<SplitTabComponent>()
    private changed = new Subject<void>()
    private cwdObserved = new Subject<TrackedTab>()
    private tabClosed = new Subject<TrackedTab>()
    private queue: Entry[] = []
    private running = 0

    /** Cached data of some tab has changed, or a tab went away */
    get changed$ (): Observable<void> { return this.changed.pipe(debounceTime(100)) }

    /** A tab was found to be in a working directory (fires again when it is seen there later) */
    get cwdObserved$ (): Observable<TrackedTab> { return this.cwdObserved }

    get tabClosed$ (): Observable<TrackedTab> { return this.tabClosed }

    private constructor (private app: AppService) {
        for (const tab of app.tabs) {
            this.trackTopLevel(tab)
        }
        app.tabOpened$.subscribe(tab => this.trackTopLevel(tab))
    }

    get (tab: BaseTabComponent): TrackedTab|null {
        return this.entries.get(tab) ?? null
    }

    all (): TrackedTab[] {
        return [...this.entries.values()]
    }

    /** Refreshes every tab in the background; `changed$` fires if anything turns out different */
    refreshAll (): void {
        for (const entry of this.entries.values()) {
            this.scheduleRefresh(entry, 0)
        }
    }

    /** Selects the tab, or the tab that contains this pane and then the pane within it */
    focus (tab: BaseTabComponent): void {
        const parent = this.app.getParentTab(tab)
        if (parent) {
            // The split tab focuses its remembered pane whenever it gets the focus itself,
            // so this holds for a tab that is in the background too
            parent.focus(tab)
            this.app.selectTab(parent)
        } else if (this.app.tabs.includes(tab)) {
            this.app.selectTab(tab)
        }
    }

    private trackTopLevel (tab: BaseTabComponent): void {
        if (tab instanceof SplitTabComponent) {
            if (this.trackedSplits.has(tab)) {
                return
            }
            this.trackedSplits.add(tab)
            for (const pane of tab.getAllTabs()) {
                this.track(pane)
            }
            // Both complete when the split tab is destroyed
            tab.tabAdded$.subscribe(pane => this.track(pane))
            tab.tabAdopted$.subscribe(pane => this.track(pane))
        } else {
            this.track(tab)
        }
    }

    private track (tab: BaseTabComponent): void {
        // A terminal tab without a profile is not one of ours to describe (and would only
        // come from a plugin that builds tabs by hand)
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!(tab instanceof BaseTerminalTabComponent) || !tab.profile || this.entries.has(tab)) {
            return
        }
        const entry: Entry = {
            tab,
            cwd: null,
            process: null,
            lastActivity: Date.now(),
            subscriptions: [],
            refreshedAt: 0,
            refreshing: false,
            refreshTimer: null,
        }
        this.entries.set(tab, entry)

        // A plain assignment per chunk of output is cheaper than any throttling operator
        const touch = () => {
            entry.lastActivity = Date.now()
        }
        const watchInput = () => {
            if (this.entries.has(tab) && tab.frontend) {
                entry.subscriptions.push(tab.input$.subscribe(touch))
            }
        }
        if (tab.frontend) {
            watchInput()
        } else {
            entry.subscriptions.push(tab.frontendReady$.pipe(first()).subscribe(watchInput))
        }

        entry.subscriptions.push(
            tab.output$.subscribe(touch),
            tab.focused$.subscribe(() => this.scheduleRefresh(entry)),
            tab.titleChange$.subscribe(() => this.scheduleRefresh(entry)),
            tab.sessionChanged$.subscribe(() => this.scheduleRefresh(entry)),
            tab.destroyed$.subscribe(() => this.untrack(entry)),
        )
        this.scheduleRefresh(entry)
    }

    private untrack (entry: Entry): void {
        if (!this.entries.delete(entry.tab)) {
            return
        }
        clearTimeout(entry.refreshTimer)
        for (const subscription of entry.subscriptions) {
            subscription.unsubscribe()
        }
        this.tabClosed.next(entry)
        this.changed.next()
    }

    private scheduleRefresh (entry: Entry, delay = REFRESH_DELAY): void {
        // Too soon after the last one: do it later rather than not at all, the trigger
        // (a new session, a changed title) means the cached data is probably stale
        delay = Math.max(delay, entry.refreshedAt + MIN_REFRESH_INTERVAL - Date.now())
        clearTimeout(entry.refreshTimer)
        entry.refreshTimer = setTimeout(() => this.enqueue(entry), delay)
    }

    private enqueue (entry: Entry): void {
        if (entry.refreshing || this.queue.includes(entry)) {
            return
        }
        this.queue.push(entry)
        this.drain()
    }

    private drain (): void {
        while (this.running < REFRESH_CONCURRENCY && this.queue.length) {
            const entry = this.queue.shift()!
            this.running++
            this.refresh(entry).finally(() => {
                this.running--
                this.drain()
            })
        }
    }

    private async refresh (entry: Entry): Promise<void> {
        if (!this.entries.has(entry.tab)) {
            return
        }
        entry.refreshing = true
        let cwd: string|null = null
        let process: string|null = null
        try {
            const session = entry.tab.session
            if (session?.open && session.supportsWorkingDirectory()) {
                cwd = await session.getWorkingDirectory()
            }
        } catch {
            // The session went away while we were asking
        }
        try {
            process = (await entry.tab.getCurrentProcess())?.name ?? null
        } catch {
            // Same
        }
        entry.refreshing = false
        entry.refreshedAt = Date.now()

        if (!this.entries.has(entry.tab)) {
            return
        }
        const changed = cwd !== entry.cwd || process !== entry.process
        entry.cwd = cwd
        entry.process = process
        if (cwd) {
            this.cwdObserved.next(entry)
        }
        if (changed) {
            this.changed.next()
        }
    }
}
