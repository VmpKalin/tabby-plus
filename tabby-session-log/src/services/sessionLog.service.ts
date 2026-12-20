import * as path from 'path'
import { Injectable, NgZone } from '@angular/core'
import { Observable, Subject, Subscription } from 'rxjs'
import { AppService, BaseTabComponent, ConfigService, NotificationsService, PlatformService, SplitTabComponent, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent, ResizeEvent } from 'tabby-terminal'

import { applyRetention, prepareDirectory } from '../logFile'
import { echoesTypedInput } from '../model/echo'
import { renderFileName } from '../model/fileName'
import { megabytes } from '../model/limits'
import { AutoRecordRule, RuleSubject, confirmedRules, matchesAnyRule, normalizeRules, ruleKey } from '../model/rules'
import { LogFormat, Recording } from '../recording'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type Terminal = BaseTerminalTabComponent<any>

interface ActiveRecording {
    recording: Recording
    subscriptions: Subscription[]
    badge: HTMLElement|null
    auto: boolean
}

const DEFAULT_FOLDER_NAME = 'session-logs'
const BADGE_CLASS = 'session-log-badge'
const HEADER_CLASS = 'session-log-recording'
const CONFIRMED_RULES_KEY = 'sessionLogConfirmedAutoRecordRules'

/**
 * Records what terminal tabs print. Only output is ever passed on: the subscription below is
 * to the tab's output stream, and nothing in this plugin reads its input.
 *
 * Which tabs are being recorded is kept in memory only, so nothing resumes by itself after
 * a restart.
 */
@Injectable({ providedIn: 'root' })
export class SessionLogService {
    private active = new Map<Terminal, ActiveRecording>()
    private starting = new Set<Terminal>()
    /** Stopped, but the file is not closed yet: the window may go away before that finishes */
    private stopping = new Set<Recording>()
    private changed = new Subject<void>()
    private headerUpdate: ReturnType<typeof setTimeout>|null = null

    /** Fires when a recording starts or stops */
    get changed$ (): Observable<void> { return this.changed }

    private constructor (
        private config: ConfigService,
        private platform: PlatformService,
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private zone: NgZone,
    ) {
        // The window is closing or reloading: nothing asynchronous will finish from here
        window.addEventListener('beforeunload', () => this.stopAllSync())
        this.app.tabsChanged$.subscribe(() => this.scheduleHeaderUpdate())
        this.changed$.subscribe(() => this.scheduleHeaderUpdate())
    }

    get defaultFormat (): LogFormat {
        return this.config.store.sessionLog.format === 'cast' ? 'cast' : 'text'
    }

    /** Where logs go; null when there is no place for them (no folder set and no config file on disk) */
    getDirectory (): string|null {
        const configured = this.config.store.sessionLog.directory
        if (typeof configured === 'string' && configured.trim()) {
            return path.isAbsolute(configured.trim()) ? configured.trim() : null
        }
        return this.getDefaultDirectory()
    }

    getDefaultDirectory (): string|null {
        const configPath = this.platform.getConfigPath()
        return configPath ? path.join(path.dirname(configPath), DEFAULT_FOLDER_NAME) : null
    }

    isRecording (tab: BaseTabComponent|null|undefined): boolean {
        return !!tab && this.active.has(tab as Terminal)
    }

    /** The file a tab is being recorded to */
    getPath (tab: BaseTabComponent): string|null {
        return this.active.get(tab as Terminal)?.recording.path ?? null
    }

    get activeCount (): number { return this.active.size }

    matchesAutoRecord (tab: Terminal): boolean {
        const rules = this.getConfirmedRules()
        return !!rules.length && matchesAnyRule(rules, this.describe(tab))
    }

    /**
     * The auto-record rules that are in effect. A rule counts only once it was confirmed on
     * this computer's settings page; rules that arrive through config sync or an import must
     * not start recording by themselves. The confirmations are kept in the window's local
     * storage, which does not travel with the config.
     */
    getConfirmedRules (): AutoRecordRule[] {
        return confirmedRules(this.config.store.sessionLog.autoRecord, this.readConfirmedKeys())
    }

    confirmRules (rules: AutoRecordRule[]): void {
        // Confirmations of rules that no longer exist are dropped along the way
        const current = new Set(normalizeRules(this.config.store.sessionLog.autoRecord).map(ruleKey))
        const keys = new Set([...this.readConfirmedKeys(), ...rules.map(ruleKey)])
        try {
            window.localStorage.setItem(CONFIRMED_RULES_KEY, JSON.stringify([...keys].filter(x => current.has(x))))
        } catch {
            // No storage: the rules stay inactive
        }
    }

    private readConfirmedKeys (): string[] {
        try {
            const value = JSON.parse(window.localStorage.getItem(CONFIRMED_RULES_KEY) ?? '[]')
            return Array.isArray(value) ? value.filter(x => typeof x === 'string') : []
        } catch {
            return []
        }
    }

    async toggle (tab: Terminal): Promise<void> {
        if (this.isRecording(tab)) {
            await this.stop(tab)
        } else {
            await this.start(tab)
        }
    }

    /** Whether this tab copies what is typed into its output, see echoesTypedInput() */
    echoesInput (tab: Terminal): boolean {
        const profile = tab.profile as any
        const session = tab.session as any
        return echoesTypedInput({
            type: profile?.type,
            inputMode: profile?.options?.inputMode,
            forceEcho: session?.streamProcessor?.forceEcho,
        })
    }

    async start (tab: Terminal, options: { format?: LogFormat, auto?: boolean } = {}): Promise<boolean> {
        if (this.active.has(tab) || this.starting.has(tab)) {
            return false
        }
        this.starting.add(tab)
        try {
            return await this.doStart(tab, options)
        } finally {
            this.starting.delete(tab)
        }
    }

    private async doStart (tab: Terminal, options: { format?: LogFormat, auto?: boolean }): Promise<boolean> {
        if (this.echoesInput(tab)) {
            if (options.auto) {
                this.notifications.info(
                    this.translate.instant('Not recorded automatically: {title}', { title: this.titleOf(tab) }),
                    this.translate.instant('This connection echoes what you type into its output, so a recording would contain typed passwords.'),
                )
                return false
            }
            if (!await this.confirmEcho()) {
                return false
            }
        }
        const directory = this.getDirectory()
        if (!directory) {
            this.notifications.error(
                this.translate.instant('Session log: no log folder'),
                this.translate.instant('Set an absolute path under Settings, Session log.'),
            )
            return false
        }
        const settings = this.config.store.sessionLog
        const format = options.format ?? this.defaultFormat
        const subject = this.describe(tab)
        const title = this.titleOf(tab)
        // Not set until the terminal has been shown once
        const size = tab.size as ResizeEvent|undefined

        const state = { destroyed: false }
        const destroyedSubscription = tab.destroyed$.subscribe(() => {
            state.destroyed = true
            void this.stop(tab, { silent: true })
        })
        const recording = await this.zone.runOutsideAngular(() => Recording.start({
            format,
            directory,
            baseName: renderFileName(settings.fileNameTemplate, { title, profile: subject.name, host: subject.host }, new Date()),
            title,
            columns: size?.columns ?? 80,
            rows: size?.rows ?? 24,
            timestamps: !!settings.timestamps,
            redact: settings.redact !== false,
            redactLineAfterPrompt: !!settings.redactLineAfterPrompt,
            pauseInAltScreen: settings.pauseInAlternateScreen !== false,
            maxFileBytes: megabytes(settings.maxFileSizeMB, 50),
            onError: error => this.zone.run(() => this.onWriteError(tab, error)),
        })).catch(error => {
            this.notifications.error(this.translate.instant('Session log: could not create the log file'), this.errorText(error))
            return null
        })
        if (!recording) {
            destroyedSubscription.unsubscribe()
            return false
        }
        if (state.destroyed) {
            await this.close(recording)
            return false
        }

        const subscriptions = [destroyedSubscription]
        // Output only. Timers of the writer must not wake Angular up, hence the zone.
        subscriptions.push(tab.binaryOutput$.subscribe(data => {
            this.zone.runOutsideAngular(() => recording.feed(data))
        }))
        const watchSize = () => {
            if (tab.frontend) {
                subscriptions.push(tab.frontend.resize$.subscribe(x => recording.resize(x.columns, x.rows)))
            }
        }
        if (tab.frontend) {
            watchSize()
        } else {
            subscriptions.push(tab.frontendReady$.subscribe(watchSize))
        }

        this.active.set(tab, { recording, subscriptions, badge: this.addBadge(tab), auto: !!options.auto })
        this.changed.next()
        if (options.auto) {
            this.notifications.info(
                this.translate.instant('Recording automatically: {title}', { title }),
                this.translate.instant('An auto-record rule matches. Output goes to {name}.', { name: path.basename(recording.path) }),
            )
        } else {
            this.notifications.info(
                this.translate.instant('Recording output to {name}', { name: path.basename(recording.path) }),
                this.translate.instant('Everything this terminal prints is saved, including secrets it shows.'),
            )
        }
        this.cleanUp(directory)
        return true
    }

    async stop (tab: Terminal, options: { silent?: boolean } = {}): Promise<void> {
        const entry = this.release(tab)
        if (!entry) {
            return
        }
        await this.close(entry.recording)
        if (!options.silent) {
            this.notifications.info(this.translate.instant('Recording saved: {name}', { name: path.basename(entry.recording.path) }))
        }
    }

    /** Makes sure the file holds everything printed so far, and returns its path */
    async flush (tab: Terminal): Promise<string|null> {
        const entry = this.active.get(tab)
        if (!entry) {
            return null
        }
        await entry.recording.flush()
        return entry.recording.path
    }

    /** Creates the log folder if needed and shows it in the file manager */
    async revealDirectory (): Promise<void> {
        const directory = this.getDirectory()
        if (!directory) {
            this.notifications.error(this.translate.instant('Session log: no log folder'))
            return
        }
        try {
            this.platform.openPath(await prepareDirectory(directory))
        } catch (error) {
            this.notifications.error(this.translate.instant('Session log: could not open the log folder'), this.errorText(error))
        }
    }

    private describe (tab: Terminal): RuleSubject {
        const profile = tab.profile as any
        const groupId = typeof profile?.group === 'string' ? profile.group : undefined
        const groups = this.config.store.groups
        const group = groupId && Array.isArray(groups) ? groups.find((x: any) => x?.id === groupId) : undefined
        const host = profile?.options?.host
        return {
            profileId: typeof profile?.id === 'string' ? profile.id : undefined,
            groupId,
            groupName: typeof group?.name === 'string' ? group.name : undefined,
            name: typeof profile?.name === 'string' ? profile.name : undefined,
            host: typeof host === 'string' ? host : undefined,
        }
    }

    private release (tab: Terminal): ActiveRecording|null {
        const entry = this.active.get(tab)
        if (!entry) {
            return null
        }
        this.active.delete(tab)
        for (const subscription of entry.subscriptions) {
            subscription.unsubscribe()
        }
        entry.badge?.remove()
        this.changed.next()
        return entry
    }

    private onWriteError (tab: Terminal, error: Error): void {
        const entry = this.release(tab)
        if (!entry) {
            return
        }
        // Lets go of the file; there is nothing left to write
        void this.close(entry.recording)
        this.notifications.error(
            this.translate.instant('Session log stopped: could not write to {name}', { name: path.basename(entry.recording.path) }),
            this.errorText(error),
        )
    }

    /** Writes the end of a recording and closes its file */
    private async close (recording: Recording): Promise<void> {
        this.stopping.add(recording)
        try {
            await recording.stop()
        } finally {
            this.stopping.delete(recording)
        }
    }

    /**
     * The window is closing. Tabs are usually destroyed first, so most recordings are already
     * in `stopping` with their last output still in memory; those are finished here as well.
     */
    private stopAllSync (): void {
        for (const tab of [...this.active.keys()]) {
            this.release(tab)?.recording.stopSync()
        }
        for (const recording of this.stopping) {
            recording.stopSync()
        }
        this.stopping.clear()
    }

    private titleOf (tab: Terminal): string {
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        return tab.customTitle || tab.title || (typeof tab.profile?.name === 'string' ? tab.profile.name : '')
    }

    private async confirmEcho (): Promise<boolean> {
        const response = (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('This recording would include what you type'),
            detail: this.translate.instant(
                'This connection echoes typed input locally (local echo or readline input mode, or telnet), so everything you type ' +
                'becomes part of the output, including passwords at prompts that would otherwise hide them. ' +
                'Redaction cannot be relied on to catch them.',
            ),
            buttons: [
                this.translate.instant('Record anyway'),
                this.translate.instant('Cancel'),
            ],
            defaultId: 1,
            cancelId: 1,
        })).response
        return response === 0
    }

    private errorText (error: any): string {
        // Node's messages name the system call and the path, never file contents
        return typeof error?.message === 'string' ? error.message.substring(0, 300) : ''
    }

    /** Deletes old logs, if the user set a retention time or a total size; see applyRetention() */
    private cleanUp (directory: string): void {
        const settings = this.config.store.sessionLog
        const retentionDays = typeof settings.retentionDays === 'number' ? settings.retentionDays : 0
        const maxTotalBytes = megabytes(settings.maxTotalSizeMB, 0)
        if (!(retentionDays > 0) && !(maxTotalBytes > 0)) {
            return
        }
        const inUse = [...this.active.values()].flatMap(x => x.recording.paths)
        applyRetention(directory, { retentionDays, maxTotalBytes, inUse }).catch(() => null)
    }

    private addBadge (tab: Terminal): HTMLElement|null {
        const host = tab.element.nativeElement as HTMLElement|undefined
        if (!host) {
            return null
        }
        const badge = document.createElement('div')
        badge.className = BADGE_CLASS
        badge.textContent = 'REC'
        host.appendChild(badge)
        return badge
    }

    private scheduleHeaderUpdate (): void {
        if (this.headerUpdate) {
            return
        }
        // After Angular has rendered the tab bar
        this.headerUpdate = setTimeout(() => {
            this.headerUpdate = null
            this.updateHeaders()
        }, 50)
    }

    /**
     * Marks the headers of tabs with a recording pane. There is no extension point for the
     * tab header, so this relies on the tab bar rendering app.tabs in order; if the number of
     * headers does not match, nothing is marked (the badge inside the pane is always there).
     */
    private updateHeaders (): void {
        const headers = Array.from(document.querySelectorAll('tab-header'))
        const tabs = this.app.tabs
        const usable = headers.length === tabs.length
        headers.forEach((header, index) => {
            const tab = tabs[index]
            const recording = usable && (
                this.isRecording(tab) ||
                tab instanceof SplitTabComponent && tab.getAllTabs().some(x => this.isRecording(x))
            )
            header.classList.toggle(HEADER_CLASS, recording)
        })
    }
}
