import { Injectable, NgZone } from '@angular/core'
import { lastValueFrom } from 'rxjs'
import { AppService, ConfigService, HostWindowService, NotificationsService, SplitTabComponent, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'
import { SettingsTabComponent } from 'tabby-settings'

import { CompiledTrigger, SlowTriggerTracker, compileTrigger } from '../model/matcher'
import { PaneContext, groupChain, scopeMatches } from '../model/scope'
import { TriggerSettings, readSettings } from '../model/settings'
import { MAX_BODY_LENGTH, MAX_TITLE_LENGTH, renderTemplate, sanitizeText } from '../model/template'
import { DEFAULT_NOTIFICATION_TITLE, Trigger, normalizeTriggers } from '../model/trigger'
import { PaneWatcher, WatcherHost } from '../paneWatcher'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type TerminalTab = BaseTerminalTabComponent<any>

/** A trigger's bell is heard at most this often per pane */
const BELL_INTERVAL_MS = 1000

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TriggersService implements WatcherHost {
    settings: TriggerSettings = readSettings(null)
    /** Goes up whenever the set of runnable triggers changes */
    generation = 0

    private compiled: CompiledTrigger[] = []
    private watchers = new Map<TerminalTab, PaneWatcher>()
    private slow = new SlowTriggerTracker(this.settings.slowMatchMs, this.settings.slowMatchStrikes)
    /** Triggers switched off for the session for being slow: ID to the pattern that was slow */
    private paused = new Map<string, string>()
    private audio?: AudioContext

    constructor (
        private app: AppService,
        private config: ConfigService,
        private hostWindow: HostWindowService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private zone: NgZone,
    ) {
        // The config is loaded after the services are made: `config.store` does not exist until
        // `ready$` fires, and this service is constructed while the app is still starting up
        this.config.ready$.subscribe(() => this.reload())
        this.config.changed$.subscribe(() => this.reload())
    }

    /** The plugin's part of the config, or undefined while the config is still loading */
    private get section (): Record<string, unknown>|undefined {
        return this.config.store?.triggers
    }

    /** The config file is hand-editable, so what comes out of it is cleaned up on every read */
    get triggers (): Trigger[] {
        return normalizeTriggers(this.section?.items, () => this.newId())
    }

    async save (triggers: Trigger[]): Promise<void> {
        // save() itself waits for the config to be loaded; the store is only there afterwards
        await lastValueFrom(this.config.ready$)
        this.config.store.triggers.items = triggers
        await this.config.save()
    }

    newId (): string {
        return window.crypto.randomUUID()
    }

    // --- panes ---

    attach (tab: TerminalTab): void {
        if (this.watchers.has(tab) || !(tab.frontend instanceof XTermFrontend)) {
            return
        }
        this.watchers.set(tab, new PaneWatcher(tab, tab.frontend.xterm, this.contextOf(tab), this))
    }

    detach (tab: TerminalTab): void {
        this.watchers.get(tab)?.dispose()
        this.watchers.delete(tab)
    }

    watcherFor (tab: unknown): PaneWatcher|null {
        return this.watchers.get(tab as TerminalTab) ?? null
    }

    /** The terminal the user is looking at: the focused pane when the tab is split */
    focusedTerminal (): TerminalTab|null {
        let tab = this.app.activeTab
        if (tab instanceof SplitTabComponent) {
            tab = tab.getFocusedTab()
        }
        return tab instanceof BaseTerminalTabComponent ? tab : null
    }

    toggle (tab: TerminalTab): void {
        const watcher = this.watcherFor(tab)
        if (!watcher) {
            return
        }
        watcher.enabled = !watcher.enabled
        watcher.refresh()
        this.notifications.notice(this.translate.instant(watcher.enabled ? 'Triggers are on in this terminal' : 'Triggers are off in this terminal'))
    }

    clearHighlights (tab: TerminalTab): void {
        this.watcherFor(tab)?.clearHighlights()
    }

    openSettings (): void {
        const existing = this.app.tabs.find(tab => tab instanceof SettingsTabComponent) as SettingsTabComponent|undefined
        if (existing) {
            existing.activeTab = 'triggers'
            this.app.selectTab(existing)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'triggers' } })
        }
    }

    // --- slow triggers ---

    isPaused (compiled: CompiledTrigger): boolean {
        return this.paused.size > 0 && this.paused.has(compiled.trigger.id)
    }

    isPausedId (id: string): boolean {
        return this.paused.has(id)
    }

    resume (id: string): void {
        this.paused.delete(id)
        this.slow.reset(id)
    }

    recordTiming (compiled: CompiledTrigger, elapsedMs: number): void {
        if (elapsedMs < this.settings.slowMatchMs || !this.slow.record(compiled.trigger.id, elapsedMs)) {
            return
        }
        const { id, name } = compiled.trigger
        this.paused.set(id, compiled.regex.source + compiled.regex.flags)
        // Says which trigger, never what it was looking at
        this.zone.run(() => {
            this.notifications.error(
                this.translate.instant('Trigger "{name}" is switched off until Tabby restarts', { name: name || id }),
                this.translate.instant('Its regular expression took too long on a line of output. Simplify it in Settings > Triggers.'),
            )
        })
    }

    // --- what a pane asks for ---

    triggersFor (context: PaneContext): CompiledTrigger[] {
        return this.compiled.filter(x => scopeMatches(x.trigger.scope, context))
    }

    runOutside (callback: () => void): void {
        this.zone.runOutsideAngular(callback)
    }

    /**
     * Everything a match can cause besides the highlight. None of it sends anything to the
     * terminal or starts a program.
     */
    perform (watcher: PaneWatcher, compiled: CompiledTrigger, matchedText: string): void {
        const { trigger } = compiled
        const tab = watcher.tab
        const now = performance.now()

        if (trigger.markActivity && !tab.hasFocus && !tab.hasActivity) {
            this.zone.run(() => tab.displayActivity())
        }
        if (trigger.bell && watcher.limiter.allow(`bell:${trigger.id}`, BELL_INTERVAL_MS, now)) {
            this.playBell(tab)
        }
        if (trigger.notify.enabled) {
            const attended = tab.hasFocus && document.hasFocus()
            if (this.settings.notifyOnlyWhenUnattended && attended) {
                return
            }
            if (!watcher.limiter.allow(`notify:${trigger.id}`, this.settings.notifyIntervalMs, now)) {
                return
            }
            this.notify(tab, trigger, matchedText)
        }
    }

    private notify (tab: TerminalTab, trigger: Trigger, matchedText: string): void {
        const values = { match: matchedText, tab: tab.title, trigger: trigger.name }
        const title = renderTemplate(trigger.notify.title || DEFAULT_NOTIFICATION_TITLE, values, MAX_TITLE_LENGTH) ||
            sanitizeText(trigger.name, MAX_TITLE_LENGTH) || 'Trigger'
        const body = renderTemplate(trigger.notify.body, values, MAX_BODY_LENGTH)
        try {
            const shown = new Notification(title, { body })
            shown.addEventListener('click', () => this.zone.run(() => {
                this.hostWindow.bringToFront()
                const parent = this.app.getParentTab(tab)
                this.app.selectTab(parent ?? tab)
                parent?.focus(tab)
            }))
        } catch {
            // No notification support here; the highlight is still there
        }
    }

    private playBell (tab: TerminalTab): void {
        try {
            // The terminal's own bell sound when there is one
            const player: unknown = (tab as any).bellPlayer
            if (player instanceof HTMLAudioElement) {
                player.play().catch(() => null)
                return
            }
            this.audio ??= new AudioContext()
            const start = this.audio.currentTime
            const oscillator = this.audio.createOscillator()
            const gain = this.audio.createGain()
            oscillator.frequency.value = 880
            gain.gain.setValueAtTime(0.1, start)
            gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.15)
            oscillator.connect(gain)
            gain.connect(this.audio.destination)
            oscillator.start(start)
            oscillator.stop(start + 0.16)
        } catch {
            // No sound then
        }
    }

    // --- config ---

    private reload (): void {
        this.settings = readSettings(this.section)
        this.slow = new SlowTriggerTracker(this.settings.slowMatchMs, this.settings.slowMatchStrikes)
        this.compiled = this.triggers
            .map(x => compileTrigger(x))
            .filter((x): x is CompiledTrigger => !!x)
        // An edited pattern gets a fresh start
        for (const [id, signature] of [...this.paused]) {
            const current = this.compiled.find(x => x.trigger.id === id)
            if (!current || current.regex.source + current.regex.flags !== signature) {
                this.paused.delete(id)
            }
        }
        this.generation++
        for (const watcher of this.watchers.values()) {
            watcher.refresh()
        }
    }

    private contextOf (tab: TerminalTab): PaneContext {
        const profile = (tab.profile ?? {}) as { id?: unknown, name?: unknown, group?: unknown, options?: Record<string, unknown> }
        const host = profile.options?.host
        return {
            profileId: typeof profile.id === 'string' ? profile.id : undefined,
            profileName: typeof profile.name === 'string' ? profile.name : undefined,
            groupIds: groupChain(profile.group, this.config.store?.groups),
            host: typeof host === 'string' && host ? host : undefined,
        }
    }
}
