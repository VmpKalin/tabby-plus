import { Injectable } from '@angular/core'
import { Subscription } from 'rxjs'
import { AppService, BaseTabComponent, ConfigService, SplitTabComponent } from 'tabby-core'
import { BaseSession, BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'

import { GuardMiddleware } from '../guardMiddleware'
import { ColorState, Environment, nextTabColor } from '../model/environments'
import { EnvironmentsService } from './environments.service'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type TerminalTab = BaseTerminalTabComponent<any>

/** A command line longer than this many screen rows is read from its last rows only */
const MAX_WRAPPED_ROWS = 40
const MAX_SCREEN_CHARS = 4000

export interface TrackedTerminal {
    environment: Environment|null
    color: ColorState
    /** Tabby's own "Paste multiple lines?" has been answered for the input arriving now */
    pasteConfirmed: boolean
    wrappedPaste: (() => Promise<void>)|null
    sessions: WeakSet<BaseSession>
    subscriptions: Subscription[]
}

/**
 * The text on the cursor's line left of the cursor, with the rows a long line wraps over.
 * Null when the terminal cannot be read. A terminal that was never shown has an empty screen.
 */
function readCursorLine (terminal: TerminalTab): string|null {
    const frontend = terminal.frontend
    if (!(frontend instanceof XTermFrontend)) {
        return null
    }
    try {
        const buffer = frontend.xterm.buffer.active
        let y = buffer.baseY + buffer.cursorY
        let line = buffer.getLine(y)
        if (!line) {
            return null
        }
        let text = line.translateToString(false, 0, buffer.cursorX)
        for (let rows = 0; line.isWrapped && y > 0 && rows < MAX_WRAPPED_ROWS && text.length < MAX_SCREEN_CHARS; rows++) {
            line = buffer.getLine(--y)
            if (!line) {
                break
            }
            text = line.translateToString(false) + text
        }
        return text.slice(-MAX_SCREEN_CHARS)
    } catch {
        return null
    }
}

/**
 * Colours and guards every terminal from the moment its tab exists. This cannot wait for a
 * terminal decorator: decorators are attached when a terminal is first shown, and a tab
 * opened in the background (a workspace, restored tabs) can be sent commands before that.
 * @hidden
 */
@Injectable({ providedIn: 'root' })
export class EnvironmentsTerminalsService {
    private terminals = new Map<TerminalTab, TrackedTerminal>()
    private splits = new WeakSet<SplitTabComponent>()
    private started = false

    constructor (
        private app: AppService,
        private config: ConfigService,
        private environments: EnvironmentsService,
    ) { }

    start (): void {
        if (this.started) {
            return
        }
        this.started = true
        this.app.tabOpened$.subscribe(tab => this.trackTab(tab))
        this.app.tabs.forEach(tab => this.trackTab(tab))
        this.environments.changed$.subscribe(() => {
            for (const [terminal, state] of this.terminals) {
                this.apply(terminal, state)
            }
        })
    }

    get (terminal: TerminalTab): TrackedTerminal|undefined {
        return this.terminals.get(terminal)
    }

    trackTab (tab: BaseTabComponent): void {
        if (tab instanceof BaseTerminalTabComponent) {
            this.track(tab)
        } else if (tab instanceof SplitTabComponent && !this.splits.has(tab)) {
            this.splits.add(tab)
            tab.getAllTabs().forEach(x => this.trackTab(x))
            // Completed by the split tab when it is destroyed
            tab.tabAdded$.subscribe(x => this.trackTab(x))
            tab.initialized$.subscribe(() => tab.getAllTabs().forEach(x => this.trackTab(x)))
        }
    }

    /** Safe to call again for the same terminal */
    track (terminal: TerminalTab): TrackedTerminal {
        const existing = this.terminals.get(terminal)
        if (existing) {
            return existing
        }
        const state: TrackedTerminal = {
            environment: null,
            color: { first: true },
            pasteConfirmed: false,
            wrappedPaste: null,
            sessions: new WeakSet(),
            subscriptions: [],
        }
        this.terminals.set(terminal, state)
        this.wrapPaste(terminal, state)
        this.apply(terminal, state)
        this.guardSession(terminal, state)
        // The session is replaced when a tab connects, reconnects or is duplicated
        state.subscriptions.push(terminal.sessionChanged$.subscribe(() => {
            // By now the profile is certainly there, should it have been missing when the tab appeared
            this.apply(terminal, state)
            this.guardSession(terminal, state)
        }))
        state.subscriptions.push(terminal.destroyed$.subscribe(() => this.untrack(terminal)))
        return state
    }

    private untrack (terminal: TerminalTab): void {
        const state = this.terminals.get(terminal)
        if (!state) {
            return
        }
        this.terminals.delete(terminal)
        state.subscriptions.forEach(x => x.unsubscribe())
        if (state.wrappedPaste && terminal.paste === state.wrappedPaste) {
            // Back to the method of the class
            delete (terminal as any).paste
        }
    }

    /** One guard per session, at the terminal end of its middleware stack */
    private guardSession (terminal: TerminalTab, state: TrackedTerminal): void {
        const session = terminal.session
        if (!session || state.sessions.has(session)) {
            return
        }
        state.sessions.add(session)
        session.middleware.push(new GuardMiddleware({
            mode: () => state.environment?.confirm ?? 'off',
            // Before the terminal was first shown there is no screen: nothing full-screen can be
            // seen running, and the cursor's line reads as empty
            alternateScreen: () => terminal.frontend?.isAlternateScreenActive() ?? terminal.alternateScreenActive,
            readScreen: () => readCursorLine(terminal),
            patterns: () => this.environments.patterns,
            pasteConfirmed: () => state.pasteConfirmed,
            ask: question => state.environment
                ? this.environments.confirm(state.environment, this.environments.targetLabel(terminal), question)
                : Promise.resolve(true),
            wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
        }))
    }

    /**
     * Tabby asks "Paste multiple lines?" itself (when that setting is on and no full-screen
     * program is running) and then sends the paste in one piece. The guard must not ask a
     * second time, so it is told which input that is. Nothing else about pasting changes.
     */
    private wrapPaste (terminal: TerminalTab, state: TrackedTerminal): void {
        const original: () => Promise<void> = terminal.paste.bind(terminal)
        state.wrappedPaste = async (): Promise<void> => {
            state.pasteConfirmed = !!this.config.store.terminal.warnOnMultilinePaste && !terminal.alternateScreenActive
            try {
                await original()
            } finally {
                state.pasteConfirmed = false
            }
        }
        terminal.paste = state.wrappedPaste
    }

    /**
     * The tab header draws `tab.color` as a bar and a tint; the environment's colour goes there.
     */
    private apply (terminal: TerminalTab, state: TrackedTerminal): void {
        const environment = this.environments.environmentFor(terminal)
        state.environment = environment
        const next = nextTabColor({
            state: state.color,
            current: terminal.color,
            profileColor: terminal.profile?.color || null,
            wanted: environment && this.config.store.environments.colorTabs ? environment.color : null,
            environmentColors: this.environments.environments.map(x => x.color),
        })
        state.color = next.state
        if (next.color !== terminal.color) {
            terminal.color = next.color
        }
    }
}
