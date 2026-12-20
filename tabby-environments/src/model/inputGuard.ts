// Holds an Enter (or a multi-line paste) back until the user has confirmed it. Pure module:
// the terminal, the dialog and the clock are behind GuardHost.
import { ConfirmMode } from './environments'
import { Shown, countLines, decideEnter, decideMultiline } from './guard'
import { EMPTY_LINE, LineState, UNKNOWN_LINE, analyzeChunk, tokenizeInput } from './lineTracker'
import { PatternSet } from './patterns'

/** How long an Enter waits for the terminal to show what was typed before it is judged without */
export const ECHO_WAIT_MS = 150
/** Input that arrives while a question is open is kept up to this many chunks and bytes */
const MAX_QUEUED_CHUNKS = 2000
const MAX_QUEUED_BYTES = 4 * 1024 * 1024

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type GuardQuestion =
    { kind: 'command', shown: Shown, pattern?: string }
    | { kind: 'paste', text: string, lines: number }

export interface GuardHost {
    /** How the terminal's environment is guarded right now; `off` when it has none */
    mode: () => ConfirmMode
    /** A full-screen program (vim, less, htop) has the terminal */
    alternateScreen: () => boolean
    /** The cursor's line left of the cursor, or null when it cannot be read */
    readScreen: () => string|null
    patterns: () => PatternSet
    /**
     * The input arriving now is a paste the user has just confirmed in Tabby's own dialog.
     * Read when the input arrives, not when its turn comes.
     */
    pasteConfirmed: () => boolean
    ask: (question: GuardQuestion) => Promise<boolean>
    wait: (ms: number) => Promise<void>
    /** Sends input on to the session */
    forward: (data: Buffer) => void
}

/** True for input that is nothing but answers the terminal gives on its own (focus, cursor position...) */
export function isOnlyReports (text: string): boolean {
    const tokens = tokenizeInput(text)
    return tokens.length > 0 && tokens.every(x => x.type === 'ignore')
}

export class InputGuard {
    /**
     * Typed input of a guarded terminal. Lives here and in the dialog, nowhere else.
     * A guard is made when its session starts, so nothing has been typed yet.
     */
    private line: LineState = EMPTY_LINE
    private busy = false
    private closed = false
    private queue: { data: Buffer, pasteConfirmed: boolean }[] = []
    private queuedBytes = 0

    constructor (private host: GuardHost) { }

    /** Input from the terminal, in order. Never throws. */
    feed (data: Buffer): void {
        if (this.closed) {
            return
        }
        let pasteConfirmed = false
        try {
            pasteConfirmed = this.host.pasteConfirmed()
        } catch {
            pasteConfirmed = false
        }
        this.accept(data, pasteConfirmed)
    }

    private accept (data: Buffer, pasteConfirmed: boolean): void {
        if (this.busy) {
            if (this.queue.length < MAX_QUEUED_CHUNKS && this.queuedBytes + data.length <= MAX_QUEUED_BYTES) {
                this.queue.push({ data, pasteConfirmed })
                this.queuedBytes += data.length
            }
            return
        }
        let held: Promise<boolean>|null = null
        try {
            held = this.process(data, pasteConfirmed)
        } catch {
            // The guard must not be able to break typing
            this.line = UNKNOWN_LINE
            this.host.forward(data)
            return
        }
        if (held) {
            this.busy = true
            held.catch(() => false).then(confirmed => {
                this.busy = false
                this.drain(confirmed)
            })
        }
    }

    close (): void {
        this.closed = true
        this.line = UNKNOWN_LINE
        this.queue = []
        this.queuedBytes = 0
    }

    /** Sends the chunk on, or returns a promise that says whether a held chunk was sent in the end */
    private process (data: Buffer, pasteConfirmed: boolean): Promise<boolean>|null {
        const mode = this.host.mode()
        if (mode === 'off' || this.host.alternateScreen()) {
            // Not tracked: whatever was typed meanwhile is not known afterwards
            this.line = UNKNOWN_LINE
            this.host.forward(data)
            return null
        }

        const sent = this.line
        const chunk = analyzeChunk(sent, data.toString('utf-8'))
        const send = (): void => {
            this.line = chunk.next
            this.host.forward(data)
        }

        if (chunk.kind === 'none' || pasteConfirmed) {
            send()
            return null
        }
        if (chunk.kind === 'multiline') {
            if (decideMultiline(mode, false) === 'pass') {
                send()
                return null
            }
            return this.hold({ kind: 'paste', text: chunk.text, lines: countLines(chunk.text) }, send)
        }

        const decide = (final: boolean) => decideEnter({
            mode, sent, line: chunk.line, screen: this.host.readScreen(), pending: chunk.ownText, patterns: this.host.patterns(), final,
        })
        const first = decide(false)
        if (first.action === 'pass') {
            send()
            return null
        }
        const question = (shown: Shown, pattern?: string): GuardQuestion => pattern ? { kind: 'command', shown, pattern } : { kind: 'command', shown }
        if (first.action === 'ask') {
            return this.hold(question(first.shown, first.pattern), send)
        }
        return this.host.wait(ECHO_WAIT_MS).then(() => {
            if (this.closed) {
                return false
            }
            const second = decide(true)
            if (second.action === 'ask') {
                return this.hold(question(second.shown, second.pattern), send)
            }
            send()
            return true
        })
    }

    private async hold (question: GuardQuestion, send: () => void): Promise<boolean> {
        const confirmed = await this.host.ask(question)
        if (confirmed && !this.closed) {
            send()
            return true
        }
        // Cancelled: nothing of the chunk was sent, so the line in the shell is as it was
        return false
    }

    private drain (confirmed: boolean): void {
        const queue = this.queue
        this.queue = []
        this.queuedBytes = 0
        for (const { data, pasteConfirmed } of queue) {
            if (this.closed) {
                return
            }
            if (confirmed) {
                this.accept(data, pasteConfirmed)
            } else if (isOnlyReports(data.toString('utf-8'))) {
                // What was typed behind a cancelled Enter is dropped with it. The terminal's
                // own answers (the dialog taking the focus is one) still go through.
                this.host.forward(data)
            }
        }
    }
}
