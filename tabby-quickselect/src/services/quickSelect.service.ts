import { Injectable, NgZone } from '@angular/core'
import { Subscription } from 'rxjs'
import {
    AppService, ConfigService, NotificationsService, PlatformService, SplitTabComponent, TranslateService,
} from 'tabby-core'
import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'
import type { Terminal } from '@xterm/xterm'

import { LabelledMatch, assignLabels, keyToChar, sanitizeAlphabet, typeKey } from '../model/labels'
import { scan } from '../model/matcher'
import { buildPasteInput, openableUrl, preview, sanitizeText } from '../model/sanitize'
import { joinRows } from '../model/screen'
import { buildPatterns, sanitizeAction } from '../model/settings'
import { HintOverlay } from '../overlay'
import { readViewport, viewportSignature } from '../viewport'

export type QuickSelectMode = 'select' | 'open'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type TerminalTab = BaseTerminalTabComponent<any>

const WATCH_INTERVAL = 120
/** How long the release of a key that was pressed in the mode is still kept from the terminal */
const KEYUP_GRACE = 1500
const MODIFIER_KEYS = ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS']
const DIALOGS = '.modal, ngb-modal-window'
/** Text that reaches the terminal without being a key press: an input method, dictation, a drop */
const TEXT_EVENTS = ['keypress', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'drop']

interface Session {
    mode: QuickSelectMode
    tab: TerminalTab
    xterm: Terminal
    matches: LabelledMatch[]
    labels: Set<string>
    alphabet: string
    typed: string
    overlay: HintOverlay
    signature: string
    textarea: HTMLTextAreaElement|undefined
    wasReadOnly: boolean
    /** Dialogs already there when the mode started: the command palette it was started from, still closing */
    dialogs: Set<Element>
    timer: ReturnType<typeof setInterval>
    subscriptions: Subscription[]
}

/**
 * The hints mode. While it is on, every key press is taken in the capture phase at the window,
 * before xterm and before Tabby's hotkeys see it, so a label key can neither reach the shell nor
 * trigger a hotkey. Text that does not come as a key press (an input method) is stopped the same
 * way, and xterm's input field is read-only meanwhile so that no composition starts in it. The
 * terminal's own channel to the program stays open (xterm's `disableStdin` would also drop its
 * answers to status queries). The labels belong to a snapshot of the screen: when the screen
 * changes under them the mode ends rather than point at the wrong text.
 */
@Injectable({ providedIn: 'root' })
export class QuickSelectService {
    private session: Session|null = null
    /** Keys pressed during the mode whose release must not reach the terminal either */
    private heldKeys = new Set<string>()
    private keyupTimer: ReturnType<typeof setTimeout>|null = null
    private reported = new Set<string>()

    constructor (
        private app: AppService,
        private config: ConfigService,
        private notifications: NotificationsService,
        private platform: PlatformService,
        private translate: TranslateService,
        private zone: NgZone,
    ) { }

    get active (): boolean {
        return !!this.session
    }

    /** Starts the mode in `terminal` (the focused pane when not given), or ends it when it is on */
    toggle (mode: QuickSelectMode, terminal?: TerminalTab|null): void {
        if (this.session) {
            this.cancel()
            return
        }
        this.start(mode, terminal ?? this.getFocusedTerminal())
    }

    cancel (): void {
        this.finish()
    }

    private getFocusedTerminal (): TerminalTab|null {
        let tab = this.app.activeTab
        if (tab instanceof SplitTabComponent) {
            tab = tab.getFocusedTab()
        }
        return tab instanceof BaseTerminalTabComponent ? tab : null
    }

    private start (mode: QuickSelectMode, tab: TerminalTab|null): void {
        if (!tab || !(tab.frontend instanceof XTermFrontend) || !tab.frontend.xterm.element) {
            return
        }
        const xterm = tab.frontend.xterm
        const settings = this.config.store.quickselect
        const { patterns, problems } = buildPatterns(settings.patterns, settings.customPatterns)
        for (const problem of problems) {
            this.reportOnce(`problem:${problem.name}:${problem.message}`, this.translate.instant('Quick select: the pattern "{name}" is not used', { name: problem.name }), problem.message)
        }

        // Taken before the screen is read: if output arrives in between, the watcher sees the difference
        const signature = viewportSignature(xterm)
        const viewport = readViewport(xterm)
        const result = scan(joinRows(viewport.rows, viewport.firstRow), patterns, viewport.visibleRows, undefined, () => performance.now())
        for (const name of result.slow) {
            this.reportOnce(`slow:${name}`, this.translate.instant('Quick select: the pattern "{name}" took too long and was stopped', { name }))
        }
        const found = mode === 'open' ? result.matches.filter(x => openableUrl(x.text) !== null) : result.matches
        if (!found.length) {
            this.notifications.notice(this.translate.instant(mode === 'open' ? 'No links on screen' : 'Nothing to pick on screen'))
            return
        }

        const alphabet = sanitizeAlphabet(settings.alphabet)
        const matches = assignLabels(found, alphabet)
        const pasteFirst = sanitizeAction(settings.defaultAction) === 'paste'
        let status = this.translate.instant('Type a label to open the link · Esc cancels')
        if (mode === 'select') {
            status = pasteFirst
                ? this.translate.instant('Type a label to copy and paste · Shift pressed now: copy only · Esc cancels')
                : this.translate.instant('Type a label to copy · Shift pressed now: copy and paste · Esc cancels')
        }
        let overlay: HintOverlay|null = null
        try {
            overlay = new HintOverlay(xterm, matches, { dim: !!settings.dim, open: mode === 'open', status })
        } catch {
            return
        }

        const textarea = xterm.textarea
        const wasReadOnly = textarea?.readOnly ?? false
        if (textarea) {
            textarea.readOnly = true
        }
        const session: Session = {
            mode, tab, xterm, matches, alphabet, overlay, signature, textarea, wasReadOnly,
            dialogs: new Set(Array.from(document.querySelectorAll(DIALOGS))),
            labels: new Set(matches.map(x => x.label)),
            typed: '',
            timer: this.zone.runOutsideAngular(() => setInterval(() => this.watch(), WATCH_INTERVAL)),
            subscriptions: [
                tab.destroyed$.subscribe(() => this.finish()),
                tab.blurred$.subscribe(() => this.finish()),
                this.app.activeTabChange$.subscribe(() => this.finish()),
                this.config.changed$.subscribe(() => this.finish()),
            ],
        }
        this.session = session
        this.zone.runOutsideAngular(() => {
            window.addEventListener('keydown', this.onKeyDown, true)
            for (const name of TEXT_EVENTS) {
                window.addEventListener(name, this.onText, true)
            }
            window.addEventListener('keyup', this.onKeyUp, true)
            window.addEventListener('mousedown', this.onPointer, true)
            window.addEventListener('wheel', this.onPointer, { capture: true, passive: true })
            window.addEventListener('blur', this.onPointer)
            window.addEventListener('paste', this.onPaste, true)
            window.addEventListener('focusin', this.onFocusIn, true)
        })
    }

    /** Idempotent, and never throws: the terminal must get its input back whatever happened */
    private finish (): void {
        const session = this.session
        if (!session) {
            return
        }
        this.session = null
        clearInterval(session.timer)
        window.removeEventListener('keydown', this.onKeyDown, true)
        for (const name of TEXT_EVENTS) {
            window.removeEventListener(name, this.onText, true)
        }
        window.removeEventListener('mousedown', this.onPointer, true)
        window.removeEventListener('wheel', this.onPointer, true)
        window.removeEventListener('blur', this.onPointer)
        window.removeEventListener('paste', this.onPaste, true)
        window.removeEventListener('focusin', this.onFocusIn, true)
        // The keyup listener stays until the keys pressed in the mode are released
        if (this.heldKeys.size) {
            this.keyupTimer = setTimeout(() => this.releaseKeys(), KEYUP_GRACE)
        } else {
            this.releaseKeys()
        }
        for (const subscription of session.subscriptions) {
            subscription.unsubscribe()
        }
        if (session.textarea) {
            session.textarea.readOnly = session.wasReadOnly
        }
        try {
            session.overlay.dispose()
        } catch {
            // nothing left to remove
        }
    }

    private releaseKeys (): void {
        if (this.session) {
            return
        }
        if (this.keyupTimer) {
            clearTimeout(this.keyupTimer)
            this.keyupTimer = null
        }
        this.heldKeys.clear()
        window.removeEventListener('keyup', this.onKeyUp, true)
    }

    private watch (): void {
        const session = this.session
        if (!session) {
            return
        }
        let stale = true
        try {
            stale = session.overlay.isStale() || viewportSignature(session.xterm) !== session.signature
        } catch {
            // a disposed terminal throws: the mode ends
        }
        if (stale) {
            this.zone.run(() => this.finish())
        }
    }

    private swallow (event: Event): void {
        event.preventDefault()
        event.stopImmediatePropagation()
    }

    /**
     * A dialog opened over the terminal (a host key question from another tab, say): the keys are
     * for the dialog now. The mode ends and the key that showed it goes where it was going.
     */
    private endedByDialog (): boolean {
        const session = this.session
        if (session && Array.from(document.querySelectorAll(DIALOGS)).some(x => !session.dialogs.has(x))) {
            this.zone.run(() => this.finish())
            return true
        }
        return false
    }

    /** The focus went somewhere other than this terminal's own input field */
    private onFocusIn = (event: FocusEvent): void => {
        const session = this.session
        if (session && event.target !== session.textarea) {
            this.zone.run(() => this.finish())
        }
    }

    private onKeyDown = (event: KeyboardEvent): void => {
        const session = this.session
        if (!session || this.endedByDialog()) {
            return
        }
        this.swallow(event)
        if (event.repeat) {
            // Also the hotkey that started the mode, still held down
            return
        }
        this.heldKeys.add(event.code)
        if (MODIFIER_KEYS.includes(event.key)) {
            return
        }
        this.zone.run(() => {
            try {
                this.handleKey(session, event)
            } catch (error) {
                this.finish()
                // Not the error object itself: it may quote text from the screen
                console.warn('Quick select failed:', error instanceof Error ? error.name : 'error')
            }
        })
    }

    private handleKey (session: Session, event: KeyboardEvent): void {
        let key = event.key
        // A modifier still held from the hotkey that started the mode says nothing about this key;
        // one pressed since then does
        const chord = event.ctrlKey && this.pressedInMode('Control') || event.altKey && this.pressedInMode('Alt') ||
            event.metaKey && (this.pressedInMode('Meta') || this.pressedInMode('OS'))
        if (chord || event.isComposing) {
            key = 'Escape'
        } else if (key !== 'Backspace') {
            key = keyToChar(event.key, event.code, session.alphabet) ?? 'Escape'
        }
        const outcome = typeKey(session.labels, session.typed, key)
        if (outcome.kind === 'cancelled') {
            this.finish()
        } else if (outcome.kind === 'narrowed') {
            session.typed = outcome.typed
            session.overlay.setTyped(outcome.typed)
        } else {
            const match = session.matches.find(x => x.label === outcome.label)
            this.finish()
            if (match) {
                this.act(session, match.text, event.shiftKey && this.pressedInMode('Shift'))
            }
        }
    }

    private pressedInMode (modifier: string): boolean {
        return this.heldKeys.has(`${modifier}Left`) || this.heldKeys.has(`${modifier}Right`)
    }

    private act (session: Session, picked: string, shift: boolean): void {
        if (session.mode === 'open') {
            // The same door a clicked link goes through, and only for http and https
            const url = openableUrl(picked)
            if (url) {
                this.platform.openExternal(url)
            }
            return
        }
        const text = sanitizeText(picked)
        if (!text) {
            return
        }
        this.platform.setClipboard({ text })
        const pasteFirst = sanitizeAction(this.config.store.quickselect.defaultAction) === 'paste'
        const paste = pasteFirst !== shift
        if (paste) {
            const bracketed = !!this.config.store.terminal.bracketedPaste && !!session.tab.frontend?.supportsBracketedPaste()
            const data = buildPasteInput(text, bracketed)
            if (data) {
                session.tab.sendInput(data)
            }
        }
        if (this.config.store.quickselect.notify) {
            this.notifications.notice(this.translate.instant(paste ? 'Copied and pasted: {text}' : 'Copied: {text}', { text: preview(text) }))
        }
    }

    private onText = (event: Event): void => {
        if (this.session && !this.endedByDialog()) {
            this.swallow(event)
        }
    }

    private onPaste = (event: Event): void => {
        if (this.session && !this.endedByDialog()) {
            this.swallow(event)
            this.zone.run(() => this.finish())
        }
    }

    private onKeyUp = (event: KeyboardEvent): void => {
        if (this.heldKeys.delete(event.code)) {
            this.swallow(event)
        }
        if (!this.session && !this.heldKeys.size) {
            this.releaseKeys()
        }
    }

    /** A click, the wheel or leaving the window: the mode ends and the event goes where it was going */
    private onPointer = (): void => {
        if (this.session) {
            this.zone.run(() => this.finish())
        }
    }

    private reportOnce (key: string, text: string, details?: string): void {
        if (this.reported.has(key)) {
            return
        }
        this.reported.add(key)
        this.notifications.error(text, details)
    }
}
