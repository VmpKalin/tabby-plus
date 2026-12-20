import { randomUUID } from 'crypto'
import { Inject, Injectable, NgZone } from '@angular/core'
import { Observable, Subject, debounceTime, filter, takeUntil } from 'rxjs'
import { AppService, BaseTabComponent, BOOTSTRAP_DATA, BootstrapData, ConfigService, HostWindowService, Logger, LogService, NotificationsService, ProfilesService, TabRecoveryService, TabsService, TranslateService } from 'tabby-core'

import { ParkedRecord, ParkedSummary, addRecord, applyToken, deserializeParked, markActivity, newRecord, patchRecord, removeRecord, serializeParked, summarize, toolbarIconHTML } from '../model/parked'
import { cloneJSON, restoreStripped } from '../model/tokens'
import { waitUntilStarted } from './tabStart'

/** Same place core keeps `tabsRecovery`: per-machine state, not configuration */
const STORAGE_KEY = 'workspacesParkedTabs'

/** How often tokens (working directories, terminal contents) are refreshed, as core does for open tabs */
const TOKEN_REFRESH_INTERVAL = 30000

/** After output is noticed, how long until the tab's activity flag is re-armed to catch the next output */
const ACTIVITY_REARM_DELAY = 2000

/**
 * Output right after parking is not news: full-screen programs redraw when their terminal
 * loses focus, and a tab started in the background prints its banner and prompt.
 */
const PARK_SETTLE_TIME = 1500
const START_SETTLE_TIME = 5000

/**
 * Parked tabs: top-level tabs taken out of the tab bar that keep running.
 *
 * A parked tab is detached with `AppService.detachTab`, so its tab body stays mounted and
 * its session and terminal keep working. The list is also written to localStorage as
 * recovery tokens so that it survives a restart; restored entries are only re-created
 * when unparked (or right away with `workspaces.restoreParkedEagerly`).
 */
@Injectable({ providedIn: 'root' })
export class ParkedTabsService {
    records: ParkedRecord[] = []
    summary: ParkedSummary = { count: 0, attention: 0 }
    toolbarIcon = toolbarIconHTML(this.summary)

    get changed$ (): Observable<void> { return this.changed }

    private changed = new Subject<void>()
    private liveTabs = new Map<string, BaseTabComponent>()
    private detach = new Map<string, Subject<void>>()
    private recovering = new Set<string>()
    private logger: Logger

    constructor (
        private app: AppService,
        private tabRecovery: TabRecoveryService,
        private tabsService: TabsService,
        private config: ConfigService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private zone: NgZone,
        private hostWindow: HostWindowService,
        private profiles: ProfilesService,
        log: LogService,
        @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData,
    ) {
        this.logger = log.create('parkedTabs')
    }

    /** Called once when the plugin loads: brings back the list from the previous run */
    start (): void {
        this.config.ready$.toPromise().then(() => this.restore())

        setInterval(() => this.refreshAllTokens(), TOKEN_REFRESH_INTERVAL)

        // Core stops saving and then destroys every tab, parked ones included; write what
        // is known right now, before any of that can be mistaken for the user closing tabs
        this.hostWindow.windowCloseRequest$.subscribe(() => this.persist(true))
    }

    canPark (tab: BaseTabComponent): boolean {
        return !tab.parent && this.app.tabs.includes(tab)
    }

    /** Id of the parked entry this running tab belongs to */
    idOf (tab: BaseTabComponent): string|null {
        for (const [id, parkedTab] of this.liveTabs) {
            if (parkedTab === tab) {
                return id
            }
        }
        return null
    }

    park (tab: BaseTabComponent): void {
        if (!this.canPark(tab)) {
            return
        }
        const id = randomUUID()
        this.app.detachTab(tab)
        // Anything printed before parking has been seen
        tab.clearActivity()

        this.liveTabs.set(id, tab)
        this.setRecords(addRecord(this.records, newRecord(id, tab.displayTitle, Date.now())))
        this.watch(id, tab, PARK_SETTLE_TIME)
        this.refreshToken(id).then(() => this.persist())
    }

    /** Brings a parked tab back as the last, selected tab. Returns it, or `null` if that failed. */
    async unpark (id: string): Promise<BaseTabComponent|null> {
        const record = this.records.find(x => x.id === id)
        if (!record || this.recovering.has(id)) {
            return null
        }

        let tab = this.liveTabs.get(id) ?? null
        if (tab) {
            this.forget(id)
            this.app.attachTab(tab, tab.pinned ? this.app.getPinnedTabCount() : null)
        } else {
            this.recovering.add(id)
            try {
                tab = await this.recreate(record)
            } finally {
                this.recovering.delete(id)
            }
            if (!tab) {
                this.notifications.error(this.translate.instant('Could not restore the parked tab'), record.title)
                return null
            }
            this.forget(id)
            this.app.addTabRaw(tab)
        }
        this.persist(true)
        return tab
    }

    async unparkAll (): Promise<void> {
        const records = [...this.records]
        for (const record of records) {
            const tab = await this.unpark(record.id)
            if (tab && !record.live && record !== records[records.length - 1]) {
                // Freshly re-created: let it start before the next one takes the selection
                await waitUntilStarted(tab)
            }
        }
    }

    /** Closes a parked tab for good. Returns false if the tab refused to close. */
    async close (id: string): Promise<boolean> {
        const tab = this.liveTabs.get(id)
        if (tab) {
            if (!await tab.canClose()) {
                return false
            }
            // destroyed$ takes it off the list
            tab.destroy()
            this.persist(true)
            return true
        }
        this.forget(id)
        this.persist(true)
        return true
    }

    private watch (id: string, tab: BaseTabComponent, settleTime: number): void {
        const settledAt = Date.now() + settleTime
        const stop = new Subject<void>()
        this.detach.set(id, stop)

        tab.destroyed$.pipe(takeUntil(stop)).subscribe(() => {
            this.forget(id)
            this.persist()
        })

        tab.titleChange$.pipe(takeUntil(stop)).subscribe(() => {
            this.setRecords(patchRecord(this.records, id, { title: tab.displayTitle }))
        })

        tab.activity$.pipe(takeUntil(stop), filter(x => x)).subscribe(() => {
            const now = Date.now()
            if (now >= settledAt) {
                this.setRecords(markActivity(this.records, id, now))
            }
            // The flag only reports the first output; lower it again to hear about later output too
            setTimeout(() => {
                if (this.liveTabs.get(id) === tab) {
                    tab.clearActivity()
                }
            }, Math.max(ACTIVITY_REARM_DELAY, settledAt - now))
        })

        tab.recoveryStateChangedHint$.pipe(takeUntil(stop), debounceTime(1000)).subscribe(() => {
            this.refreshToken(id).then(() => this.persist())
        })

        this.watchProcess(id, tab, stop)
    }

    private async watchProcess (id: string, tab: BaseTabComponent, stop: Observable<void>): Promise<void> {
        if (!this.config.store.workspaces.notifyOnParkedProcessExit) {
            return
        }
        const running = await tab.getCurrentProcess().catch(() => null)
        if (!running || this.liveTabs.get(id) !== tab) {
            return
        }
        this.app.observeTabCompletion(tab).pipe(takeUntil(stop)).subscribe(() => {
            this.setRecords(patchRecord(this.records, id, { processDone: true }))
            const notification = new Notification(this.translate.instant('Process completed in a parked tab'), {
                body: `${running.name} - ${tab.displayTitle}`,
            })
            notification.addEventListener('click', () => this.zone.run(() => this.unpark(id)))
        })
    }

    /** Drops the entry and stops watching its tab, without touching the tab itself */
    private forget (id: string): void {
        const stop = this.detach.get(id)
        stop?.next()
        stop?.complete()
        this.detach.delete(id)
        this.liveTabs.delete(id)
        this.setRecords(removeRecord(this.records, id))
    }

    private setRecords (records: ParkedRecord[]): void {
        const apply = () => {
            this.records = records
            this.summary = summarize(records)
            this.toolbarIcon = toolbarIconHTML(this.summary)
            this.changed.next()
        }
        // Terminal output and timers may arrive outside Angular; the toolbar badge must still repaint
        if (NgZone.isInAngularZone()) {
            apply()
        } else {
            this.zone.run(apply)
        }
    }

    private async refreshToken (id: string): Promise<void> {
        const tab = this.liveTabs.get(id)
        if (!tab) {
            return
        }
        try {
            const token = await this.tabRecovery.getFullRecoveryToken(tab, { includeState: true })
            if (token && this.liveTabs.get(id) === tab) {
                this.setRecords(applyToken(this.records, id, cloneJSON(token)))
            }
        } catch (error) {
            this.logger.warn('Could not save the state of a parked tab:', error)
        }
    }

    private async refreshAllTokens (): Promise<void> {
        if (!this.liveTabs.size) {
            return
        }
        await Promise.all([...this.liveTabs.keys()].map(id => this.refreshToken(id)))
        this.persist()
    }

    /**
     * Writes the list for the next start. Like core's own tab recovery this only happens
     * in the main window, only when "recover tabs" is on, and not while core is tearing the
     * window down (`tabRecovery.enabled` is false then) - `force` is for the one write made
     * just before that, and for the ones that follow the user taking an entry off the list:
     * what was removed must not stay behind in the storage.
     */
    private persist (force = false): void {
        if (!this.bootstrapData.isMainWindow) {
            return
        }
        try {
            if (!this.config.store.recoverTabs) {
                // Nothing would read it back; restore() throws it away on the next start anyway
                window.localStorage.removeItem(STORAGE_KEY)
                return
            }
            if (!force && !this.tabRecovery.enabled) {
                return
            }
            if (!this.records.some(x => x.token)) {
                window.localStorage.removeItem(STORAGE_KEY)
                return
            }
            window.localStorage[STORAGE_KEY] = serializeParked(this.records)
        } catch (error) {
            this.logger.warn('Could not save parked tabs:', error)
        }
    }

    private async restore (): Promise<void> {
        if (!this.bootstrapData.isMainWindow) {
            return
        }
        if (!this.config.store.recoverTabs) {
            window.localStorage.removeItem(STORAGE_KEY)
            return
        }
        const restored = deserializeParked(window.localStorage[STORAGE_KEY], Date.now())
        if (!restored.length) {
            window.localStorage.removeItem(STORAGE_KEY)
            return
        }
        this.setRecords([...restored, ...this.records])
        // Rewritten at once: an entry stored by an earlier version may still hold a profile's secrets
        this.persist(true)

        if (this.config.store.workspaces.restoreParkedEagerly) {
            await this.app.ready$.toPromise()
            await this.coreRecoveryFinished()
            for (const record of restored) {
                await this.startParked(record.id)
            }
        }
    }

    /**
     * Core re-opens the tabs of the last run one after another, selecting each; starting
     * parked tabs in between would fight over the selection. `enabled` is switched on
     * right after that loop.
     */
    private async coreRecoveryFinished (): Promise<void> {
        for (let i = 0; i < 100 && !this.tabRecovery.enabled; i++) {
            await new Promise(resolve => setTimeout(resolve, 100))
        }
    }

    /** Starts a remembered tab while leaving it parked */
    private async startParked (id: string): Promise<void> {
        const record = this.records.find(x => x.id === id)
        if (!record || record.live || this.recovering.has(id)) {
            return
        }
        // Held for the whole procedure so that unparking the entry meanwhile cannot start it twice
        this.recovering.add(id)
        try {
            const tab = await this.recreate(record)
            if (!tab) {
                return
            }
            // A tab only gets a body by being added, and its terminals only start once it
            // has been shown: show it for as long as that takes, then take it out again
            const previous = this.app.activeTab
            this.app.addTabRaw(tab)
            await waitUntilStarted(tab)
            if (!this.app.tabs.includes(tab) || !this.records.some(x => x.id === id)) {
                // Closed in the meantime, or the entry was removed from the list: leave things as they are
                return
            }
            this.app.detachTab(tab)
            if (previous && this.app.tabs.includes(previous)) {
                this.app.selectTab(previous)
            }
            tab.clearActivity()
            this.liveTabs.set(id, tab)
            this.setRecords(patchRecord(this.records, id, { live: true }))
            this.watch(id, tab, START_SETTLE_TIME)
        } finally {
            this.recovering.delete(id)
        }
    }

    private async recreate (record: ParkedRecord): Promise<BaseTabComponent|null> {
        if (!record.token) {
            return null
        }
        // The stored token has no credentials or login scripts; they come from the profile as it is now
        const profiles: { id?: string }[] = await this.profiles.getProfiles().catch(() => [])
        const token = restoreStripped(record.token, id => profiles.find(x => x.id === id))
        const params = await this.tabRecovery.recoverTab(token)
        return params ? this.tabsService.create(params) : null
    }
}
