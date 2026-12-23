import { Injectable, NgZone } from '@angular/core'
import { Subscription } from 'rxjs'
import { AppService, ConfigService, HostWindowService, NotificationsService, PlatformService, SplitTabComponent, TabsService, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'

import { BandOverlay } from '../bands'
import { OutputHighlighter } from '../highlighter'
import { BlockViewerTabComponent } from '../components/blockViewerTab.component'
import { OutputType, TypeSettings } from '../model/classify'
import { clampNumber, formatDuration } from '../model/format'
import { NotificationText, QuietState, normalizeNotifyMode, notificationText, quietCheck, quietOutput, shouldNotify } from '../model/notify'
import { blockDuration } from '../model/osc133'
import { BlockTracker, BlockViewSettings, CopyResult, FinishedBlock, TrackedBlock } from '../tracker'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type TerminalTab = BaseTerminalTabComponent<any>

interface QuietWatch {
    state: QuietState
    output: Subscription
    timer: ReturnType<typeof setInterval>
}

interface Pane {
    tracker: BlockTracker|null
    bands: BandOverlay|null
    highlighter: OutputHighlighter|null
    subscriptions: Subscription[]
    quiet: QuietWatch|null
}

const QUIET_CHECK_INTERVAL = 1000

/** Command blocks of every open terminal pane, their actions and the notifications */
@Injectable({ providedIn: 'root' })
export class BlocksService {
    private panes = new Map<TerminalTab, Pane>()
    /** The viewer next to each terminal, reused for the next block */
    private viewers = new Map<TerminalTab, BlockViewerTabComponent>()

    constructor (
        private app: AppService,
        private config: ConfigService,
        private hostWindow: HostWindowService,
        private notifications: NotificationsService,
        private platform: PlatformService,
        private tabs: TabsService,
        private translate: TranslateService,
        private zone: NgZone,
    ) {
        this.config.changed$.subscribe(() => {
            for (const pane of this.panes.values()) {
                pane.tracker?.refresh()
                pane.highlighter?.refresh()
            }
        })
    }

    // Settings, read from the config each time and limited to sane values

    get viewSettings (): BlockViewSettings {
        const store = this.config.store.blocks
        return {
            gutterMarks: !!store.gutterMarks,
            commandBars: store.commandBars !== false,
            guessCommands: store.guessCommands !== false,
            rulerMarks: store.rulerMarks === 'all' || store.rulerMarks === 'off' ? store.rulerMarks : 'failures',
            showDuration: !!store.showDuration,
            durationThreshold: clampNumber(store.durationThreshold, 0, 86400, 5),
            maxBlocks: Math.round(clampNumber(store.maxBlocks, 10, 1000, 200)),
            bands: store.outputBands !== false,
            labels: store.outputLabels !== false,
            types: this.typeSettings,
        }
    }

    get typeSettings (): TypeSettings {
        const store = this.config.store.blocks
        const enabled: Partial<Record<OutputType, boolean>> = {}
        const types = store.outputTypes && typeof store.outputTypes === 'object' ? store.outputTypes : {}
        for (const type of ['markdown', 'json', 'diff', 'table', 'http', 'log', 'error'] as OutputType[]) {
            enabled[type] = types[type] !== false
        }
        return { detectByContent: store.detectByContent !== false, enabled }
    }

    get quietSeconds (): number {
        return clampNumber(this.config.store.blocks.quietSeconds, 2, 3600, 10)
    }

    // Terminals

    /** Starts following a terminal pane. Does nothing for a frontend that isn't xterm. */
    attach (tab: TerminalTab): void {
        if (this.panes.has(tab)) {
            return
        }
        const pane: Pane = { tracker: null, bands: null, highlighter: null, subscriptions: [], quiet: null }
        this.panes.set(tab, pane)
        if (!(tab.frontend instanceof XTermFrontend)) {
            return
        }
        const tracker = new BlockTracker(tab.frontend.xterm, () => this.viewSettings)
        pane.tracker = tracker
        const bands = new BandOverlay(tab.frontend.xterm, tracker)
        pane.bands = bands
        pane.highlighter = new OutputHighlighter(tab.frontend.xterm, tracker, () => this.coloursEnabled, () => bands.schedule())
        bands.highlighter = pane.highlighter
        pane.subscriptions.push(
            tracker.finished$.subscribe(finished => this.onFinished(tab, finished)),
            // The click comes from an element made in xterm's render callback, which may be outside the zone
            tracker.openRequested$.subscribe(block => this.zone.run(() => this.openRendered(tab, block))),
            tab.sessionChanged$.subscribe(() => tracker.resetSession()),
        )
    }

    detach (tab: TerminalTab): void {
        const pane = this.panes.get(tab)
        if (!pane) {
            return
        }
        this.panes.delete(tab)
        // The viewer stays open, but nothing here keeps the closed terminal alive
        this.viewers.delete(tab)
        this.stopQuietWatch(pane)
        for (const subscription of pane.subscriptions) {
            subscription.unsubscribe()
        }
        pane.highlighter?.dispose()
        pane.bands?.dispose()
        pane.tracker?.dispose()
    }

    /** Open terminal panes and whether shell integration marks were seen in them */
    listTerminals (): { tab: TerminalTab, title: string, detected: boolean }[] {
        return [...this.panes.entries()].map(([tab, pane]) => ({
            tab,
            title: tab.title,
            detected: !!pane.tracker?.detected,
        }))
    }

    get coloursEnabled (): boolean {
        return this.config.store.blocks.highlightOutput !== false
    }

    /** For all terminals, at once and after a restart */
    toggleColours (): void {
        this.config.store.blocks.highlightOutput = !this.coloursEnabled
        this.config.save()
    }

    isDetected (tab: TerminalTab): boolean {
        return !!this.panes.get(tab)?.tracker?.detected
    }

    // Actions

    jump (tab: TerminalTab, direction: 'previous'|'next'): void {
        const tracker = this.tracker(tab)
        if (tracker && !tracker.jump(direction)) {
            this.notifications.notice(this.translate.instant(direction === 'previous' ? 'No previous command' : 'No next command'))
        }
    }

    copyLastOutput (tab: TerminalTab): void {
        this.copy(this.tracker(tab)?.lastOutput())
    }

    copyOutput (tab: TerminalTab): void {
        this.copy(this.tracker(tab)?.targetOutput())
    }

    copyCommand (tab: TerminalTab): void {
        const tracker = this.tracker(tab)
        if (!tracker) {
            return
        }
        const command = tracker.targetCommand()
        if (!command) {
            this.notifications.notice(this.translate.instant('No command line to copy'))
            return
        }
        this.platform.setClipboard({ text: command })
        this.notifications.notice(this.translate.instant('Copied'))
    }

    selectBlock (tab: TerminalTab): void {
        const tracker = this.tracker(tab)
        if (tracker && !tracker.selectTargetText()) {
            this.notifications.notice(this.translate.instant('No command block here'))
        }
    }

    /**
     * Opens a snapshot of a block's output in the viewer: in a pane to the right of the terminal,
     * in the same tab. The viewer never reads the terminal again.
     */
    openRendered (tab: TerminalTab, block?: TrackedBlock): void {
        const tracker = this.tracker(tab)
        if (!tracker) {
            return
        }
        const target = block ?? tracker.viewerTarget()
        const snapshot = target ? tracker.snapshot(target) : null
        if (!snapshot) {
            this.notifications.notice(this.translate.instant('No command output here'))
            return
        }
        if (!snapshot.text.trim()) {
            this.notifications.notice(this.translate.instant('The command printed nothing'))
            return
        }
        const split = tab.parent instanceof SplitTabComponent ? tab.parent : this.app.getParentTab(tab)
        const existing = this.viewers.get(tab)
        if (existing && split && existing.parent === split && split.getAllTabs().includes(existing)) {
            existing.show(snapshot)
            split.focus(existing)
            return
        }
        const viewer = this.tabs.create({ type: BlockViewerTabComponent })
        viewer.show(snapshot)
        this.viewers.set(tab, viewer)
        viewer.destroyed$.subscribe(() => {
            if (this.viewers.get(tab) === viewer) {
                this.viewers.delete(tab)
            }
        })
        if (split) {
            split.addTab(viewer, tab, 'r').then(() => split.focus(viewer), error => {
                console.warn('Command blocks: could not open the viewer next to the terminal:', error instanceof Error ? error.message : 'error')
                this.app.addTabRaw(viewer)
            })
        } else {
            this.app.addTabRaw(viewer)
            this.app.selectTab(viewer)
        }
    }

    // "Notify when this tab goes quiet"

    isQuietWatched (tab: TerminalTab): boolean {
        return !!this.panes.get(tab)?.quiet
    }

    toggleQuietWatch (tab: TerminalTab): void {
        const pane = this.panes.get(tab)
        if (!pane) {
            return
        }
        if (pane.quiet) {
            this.stopQuietWatch(pane)
            return
        }
        const state: QuietState = { active: false, lastOutputAt: 0 }
        pane.quiet = {
            state,
            // Only the time of the output is kept, never the output
            output: tab.binaryOutput$.subscribe(() => quietOutput(state, Date.now())),
            timer: setInterval(() => {
                const seconds = this.quietSeconds
                const verdict = quietCheck(state, Date.now(), seconds, this.isWatched(tab))
                if (verdict === 'notify') {
                    this.stopQuietWatch(pane)
                    this.show(tab, {
                        title: notificationText({ tabTitle: tab.title, command: null, includeCommand: false, exitCode: null, durationMs: 0 }).title,
                        body: this.translate.instant('No output for {duration}', { duration: formatDuration(seconds * 1000) }),
                    })
                }
            }, QUIET_CHECK_INTERVAL),
        }
    }

    private stopQuietWatch (pane: Pane): void {
        if (pane.quiet) {
            pane.quiet.output.unsubscribe()
            clearInterval(pane.quiet.timer)
            pane.quiet = null
        }
    }

    // Notifications

    private onFinished (tab: TerminalTab, finished: FinishedBlock): void {
        const store = this.config.store.blocks
        const durationMs = blockDuration(finished.record)
        const notify = shouldNotify({
            durationMs,
            exitCode: finished.record.exitCode,
            explicitEnd: finished.record.explicitEnd,
        }, {
            mode: normalizeNotifyMode(store.notify),
            thresholdSeconds: clampNumber(store.notifyThreshold, 1, 86400, 15),
            watched: this.isWatched(tab),
        })
        if (!notify || durationMs === null) {
            return
        }
        this.show(tab, notificationText({
            tabTitle: tab.title,
            command: finished.command,
            includeCommand: !!store.notifyIncludeCommand,
            exitCode: finished.record.exitCode,
            durationMs,
        }))
    }

    /** The user is looking at this terminal: its tab is the active one and the window has focus */
    private isWatched (tab: TerminalTab): boolean {
        const topLevel = this.app.getParentTab(tab) ?? tab
        return this.app.activeTab === topLevel && document.hasFocus() && !document.hidden
    }

    private show (tab: TerminalTab, text: NotificationText): void {
        // The same marker on the tab header that terminal activity and program notifications use
        tab.displayActivity()
        try {
            const notification = new Notification(text.title, { body: text.body })
            notification.addEventListener('click', () => {
                if (!this.panes.has(tab)) {
                    return
                }
                this.hostWindow.bringToFront()
                const parent = this.app.getParentTab(tab)
                this.app.selectTab(parent ?? tab)
                parent?.focus(tab)
            })
        } catch {
            // No notification support on this platform: the tab marker is all there is
        }
    }

    private tracker (tab: TerminalTab): BlockTracker|null {
        const tracker = this.panes.get(tab)?.tracker ?? null
        // Blocks from before a reconnect stay usable although the new session has sent no mark yet
        if (!tracker?.usable) {
            this.notifications.notice(this.translate.instant('No shell integration in this terminal - see Settings > Command blocks'))
            return null
        }
        return tracker
    }

    private copy (result: CopyResult|null|undefined): void {
        if (result === undefined) {
            return
        }
        if (!result?.text) {
            this.notifications.notice(this.translate.instant('No command output to copy'))
            return
        }
        this.platform.setClipboard({ text: result.text })
        this.notifications.notice(this.translate.instant(result.truncated ? 'Copied (output was too long and is cut off)' : 'Copied'))
    }
}
