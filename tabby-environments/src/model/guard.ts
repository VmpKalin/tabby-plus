// When to ask before a command runs on a guarded environment, and what to show. Pure module.
import { ConfirmMode } from './environments'
import { LineState } from './lineTracker'
import { PatternSet } from './patterns'
import { MAX_SUBJECT_LENGTH } from './safeRegex'

/** What the confirmation shows of the command */
// eslint-disable-next-line @typescript-eslint/no-type-alias
export type Shown =
    /** The line as typed */
    { kind: 'typed', text: string }
    /** The line under the cursor as the terminal shows it, prompt included */
    | { kind: 'screen', text: string }
    /** Nothing: the line is not known, or the terminal did not echo what was typed */
    | { kind: 'hidden', reason: 'unknown'|'not-echoed' }

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type EnterDecision =
    { action: 'pass' }
    /** What was typed is not on the screen yet: look again in a moment, with `final` set */
    | { action: 'recheck' }
    | { action: 'ask', shown: Shown, pattern?: string }

export interface EnterQuestion {
    mode: ConfirmMode
    /** The line already sent to the shell before this chunk */
    sent: LineState
    /** The line as it is when Enter arrives */
    line: LineState
    /**
     * What the terminal shows on the cursor's line, left of the cursor: normally the prompt
     * and the command. Null when it cannot be read.
     */
    screen: string|null
    /**
     * Plain text that arrives together with the Enter and so is not on the screen yet (a
     * snippet sent with Enter). Only needed when the line is not known: a known line has it.
     */
    pending?: string
    patterns: PatternSet
    /** Set on the second look */
    final?: boolean
}

// The end of a line that asks for a secret. A shell prompt does not end in a colon after
// one of these words; a program that asks for something else in these words is not asked about.
const PASSWORD_PROMPT = /(?:password|passphrase|passcode|verification code|one-time code|\bPIN|\bOTP|\btoken)\b[^:：]{0,80}[:：]\s*$/i

export function looksLikePasswordPrompt (screen: string): boolean {
    return PASSWORD_PROMPT.test(screen.slice(-200))
}

/**
 * True when the terminal shows what was typed just left of the cursor, false when it does
 * not (no echo, or the line was changed by something that was not followed), null when
 * there is nothing to compare.
 */
export function isEchoed (sent: LineState, screen: string|null): boolean|null {
    if (!sent.known) {
        return null
    }
    const typed = sent.text.trimEnd()
    if (!typed) {
        return true
    }
    if (screen === null) {
        return null
    }
    return screen.trimEnd().endsWith(typed)
}

/**
 * Decides about one Enter.
 *
 * Typed text is put in the dialog only when the terminal itself already shows it or when it
 * matches a dangerous pattern, so that a password typed at a prompt without echo never is.
 */
export function decideEnter (q: EnterQuestion): EnterDecision {
    if (q.mode === 'off') {
        return { action: 'pass' }
    }
    const echoed = isEchoed(q.sent, q.screen)
    if (q.screen !== null && looksLikePasswordPrompt(q.screen) && !(echoed === true && q.sent.text.trim())) {
        return { action: 'pass' }
    }
    // What the line will read once the chunk is sent
    const expected = (q.screen ?? '') + (q.line.known ? '' : q.pending ?? '')
    const screen = expected.trim() ? expected.trim().slice(-MAX_SUBJECT_LENGTH) : null

    if (q.line.known) {
        const typed = q.line.text
        if (!typed.trim()) {
            return { action: 'pass' }
        }
        if (echoed === false && !q.final) {
            return { action: 'recheck' }
        }
        const pattern = q.patterns.match(typed)
        if (pattern) {
            return { action: 'ask', shown: { kind: 'typed', text: typed }, pattern }
        }
        if (q.mode === 'dangerous') {
            // Not on the screen as typed: the shell may have rewritten it (history expansion,
            // abbreviations), so what it shows is tried too
            const onScreen = echoed === false && screen ? q.patterns.match(screen) : null
            return onScreen ? { action: 'ask', shown: { kind: 'screen', text: screen! }, pattern: onScreen } : { action: 'pass' }
        }
        if (echoed === true) {
            return { action: 'ask', shown: { kind: 'typed', text: typed } }
        }
        return { action: 'ask', shown: { kind: 'hidden', reason: 'not-echoed' } }
    }

    if (q.mode === 'dangerous') {
        const pattern = screen ? q.patterns.match(screen) : null
        return pattern ? { action: 'ask', shown: { kind: 'screen', text: screen! }, pattern } : { action: 'pass' }
    }
    return { action: 'ask', shown: screen ? { kind: 'screen', text: screen } : { kind: 'hidden', reason: 'unknown' } }
}

/** Several lines sent at once to a guarded environment are always asked about */
export function decideMultiline (mode: ConfirmMode, alreadyConfirmed: boolean): 'pass'|'ask' {
    return mode === 'off' || alreadyConfirmed ? 'pass' : 'ask'
}

const MAX_SHOWN_CHARS = 1500
const MAX_SHOWN_LINES = 25

// Characters that hide or reorder text: zero-width, bidirectional controls, line/paragraph
// separators, the byte order mark
const INVISIBLE = /[\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g

function codePoint (c: string): string {
    return `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`
}

/**
 * Text for a plain-text dialog: control characters as their Unicode pictures (ESC is ␛),
 * invisible and direction-changing characters as <U+XXXX>, a line break as ⏎ followed by
 * a real one, and a cap on length and line count.
 */
export function visibleText (text: string): string {
    const total = text.length
    let shown = text.slice(0, MAX_SHOWN_CHARS)
        .replace(/\r\n?|\n/g, '\n')
        .replace(CONTROL, c => {
            const code = c.charCodeAt(0)
            return code < 0x20 ? String.fromCharCode(0x2400 + code) : code === 0x7f ? '\u2421' : codePoint(c)
        })
        .replace(INVISIBLE, codePoint)
    let lines = shown.split('\n')
    const lineCount = lines.length
    if (lineCount > MAX_SHOWN_LINES) {
        lines = lines.slice(0, MAX_SHOWN_LINES)
    }
    shown = lines.join('⏎\n')
    if (total > MAX_SHOWN_CHARS || lineCount > MAX_SHOWN_LINES) {
        shown += '\n…'
    }
    return shown
}

/** How many lines a pasted text runs as */
export function countLines (text: string): number {
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    if (lines.length > 1 && !lines[lines.length - 1]) {
        lines.pop()
    }
    return lines.length
}
