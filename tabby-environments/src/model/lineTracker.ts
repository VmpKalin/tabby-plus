// A best-effort record of the command line typed since the last Enter. Pure module.
//
// Only what goes to the shell is seen here, not what the shell does with it, so the record
// is given up ("unknown") as soon as a key is pressed whose effect depends on the shell:
// cursor movement, history, completion, word deletion and so on. It never guesses.

/** A longer line than this is not tracked */
export const MAX_LINE_LENGTH = 4096

export interface LineState {
    /** False: the line was edited in a way that cannot be followed */
    known: boolean
    /** What was typed since the last Enter; empty when not known */
    text: string
    /** Inside a bracketed paste whose end has not arrived yet */
    pasting?: boolean
}

export const EMPTY_LINE: LineState = { known: true, text: '' }
export const UNKNOWN_LINE: LineState = { known: false, text: '' }

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type InputToken =
    { type: 'text', text: string }
    | { type: 'enter' }
    | { type: 'backspace' }
    /** Ctrl-C: the shell starts a fresh line */
    | { type: 'reset' }
    /** Ctrl-U: kills the line before the cursor */
    | { type: 'kill' }
    /** Changes nothing on the line: answers the terminal sends on its own, Ctrl-L, Ctrl-D */
    | { type: 'ignore' }
    /** Anything else: the line can no longer be followed */
    | { type: 'unknown' }
    | { type: 'paste', text: string, complete: boolean }

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const PRINTABLE = /[^\x00-\x1f\x7f-\x9f]+/y
const CSI = /\x1b\[([0-9:;<=>?]*)([ -/]*)([@-~])/y
// OSC, DCS, APC, PM and SOS strings, ended by BEL or ST
const STRING_SEQUENCE = /\x1b[\]P_^X][^\x07\x1b]*(?:\x07|\x1b\\)/y

function matchAt (regex: RegExp, input: string, at: number): RegExpExecArray|null {
    regex.lastIndex = at
    return regex.exec(input)
}

/** Answers the terminal gives to the program on its own; the user typed none of them */
function isReport (params: string, intermediates: string, final: string): boolean {
    switch (final) {
        case 'R': // cursor position
        case 'c': // device attributes
        case 'n': // device status
        case 't': // window size
            return true
        case 'I': // focus in
        case 'O': // focus out
            return !params
        case 'y': // mode report
            return intermediates === '$'
        default:
            return false
    }
}

/** Splits what the terminal sends to the session into the events that matter for the line */
export function tokenizeInput (input: string, pasting = false): InputToken[] {
    const tokens: InputToken[] = []
    let i = 0

    const readPaste = (): void => {
        const end = input.indexOf(PASTE_END, i)
        if (end < 0) {
            tokens.push({ type: 'paste', text: input.slice(i), complete: false })
            i = input.length
        } else {
            tokens.push({ type: 'paste', text: input.slice(i, end), complete: true })
            i = end + PASTE_END.length
        }
    }

    if (pasting) {
        readPaste()
    }
    while (i < input.length) {
        const printable = matchAt(PRINTABLE, input, i)
        if (printable) {
            tokens.push({ type: 'text', text: printable[0] })
            i += printable[0].length
            continue
        }
        const c = input[i]
        if (c === '\x1b') {
            if (input.startsWith(PASTE_START, i)) {
                i += PASTE_START.length
                readPaste()
                continue
            }
            const csi = matchAt(CSI, input, i)
            if (csi) {
                i += csi[0].length
                if (csi[3] === 'M' && !csi[1]) {
                    // X10 mouse report: three more bytes
                    i += 3
                    tokens.push({ type: 'unknown' })
                } else {
                    tokens.push({ type: isReport(csi[1], csi[2], csi[3]) ? 'ignore' : 'unknown' })
                }
                continue
            }
            const str = matchAt(STRING_SEQUENCE, input, i)
            if (str) {
                i += str[0].length
                tokens.push({ type: 'ignore' })
                continue
            }
            // SS3 (ESC O x), Alt+key (ESC x, which includes Alt+Enter), or something cut short
            const next = input[i + 1]
            i += next === 'O' ? 3 : next === '[' || next === ']' || next === 'P' ? input.length : 2
            tokens.push({ type: 'unknown' })
            continue
        }
        i++
        if (c === '\r' || c === '\n') {
            if (c === '\r' && input[i] === '\n') {
                i++
            }
            tokens.push({ type: 'enter' })
        } else if (c === '\x0f') {
            // Ctrl-O: bash runs the line (operate-and-get-next), like Enter
            tokens.push({ type: 'enter' })
        } else if (c === '\x7f' || c === '\x08') {
            tokens.push({ type: 'backspace' })
        } else if (c === '\x03') {
            tokens.push({ type: 'reset' })
        } else if (c === '\x15') {
            tokens.push({ type: 'kill' })
        } else if (c === '\x0c' || c === '\x04') {
            tokens.push({ type: 'ignore' })
        } else {
            tokens.push({ type: 'unknown' })
        }
    }
    return tokens
}

const HAS_LINE_BREAK = /[\r\n]/
const HAS_CONTROL = /[\x00-\x1f\x7f-\x9f]/

function append (state: LineState, text: string): LineState {
    if (!state.known) {
        return UNKNOWN_LINE
    }
    if (state.text.length + text.length > MAX_LINE_LENGTH) {
        return UNKNOWN_LINE
    }
    return { known: true, text: state.text + text }
}

/** The line after one event */
export function applyToken (state: LineState, token: InputToken): LineState {
    switch (token.type) {
        case 'text':
            return append(state, token.text)
        case 'enter':
        case 'reset':
            return EMPTY_LINE
        case 'backspace': {
            if (!state.known) {
                return UNKNOWN_LINE
            }
            const chars = Array.from(state.text)
            chars.pop()
            return { known: true, text: chars.join('') }
        }
        case 'kill':
            // With the cursor at the end, which is the only place it can be while the line is
            // known, Ctrl-U empties the line. Anywhere else it leaves the rest in place.
            return state.known ? EMPTY_LINE : UNKNOWN_LINE
        case 'ignore':
            return state
        case 'paste': {
            // Pasted lines run or wait in the shell's editor: either way the line is not followed.
            // Other control characters in a paste are shown or dropped as the shell sees fit.
            const next = HAS_CONTROL.test(token.text) ? UNKNOWN_LINE : append(state, token.text)
            return token.complete ? next : { ...next, pasting: true }
        }
        default:
            return UNKNOWN_LINE
    }
}

export interface ChunkAnalysis {
    /**
     * `none`: nothing in the chunk runs a command.
     * `enter`: the chunk ends a line once, with nothing typed after it.
     * `multiline`: a paste with a line break in it, or several lines sent at once.
     */
    kind: 'none'|'enter'|'multiline'
    /** `enter`: the line as it is when Enter arrives, with what the chunk itself adds to it */
    line: LineState
    /** `enter`: whether the chunk itself changed the line before its Enter (e.g. a snippet sent with Enter) */
    ownInput: boolean
    /**
     * `enter`: the plain text the chunk itself puts on the line before its Enter. On a line
     * that is not known this is the one part of it that is.
     */
    ownText: string
    /** `multiline`: the text sent, without the paste markers */
    text: string
    /** The line once the whole chunk has been sent */
    next: LineState
}

/** What sending `chunk` to a shell whose line is `state` would do */
export function analyzeChunk (state: LineState, chunk: string): ChunkAnalysis {
    const tokens = tokenizeInput(chunk, !!state.pasting)
    let current: LineState = state.pasting ? { known: state.known, text: state.text } : state
    let enters = 0
    let multiline = false
    let ownInput = false
    let line = state
    let ownText = ''
    const pieces: string[] = []

    for (const token of tokens) {
        if (token.type === 'enter') {
            enters++
            if (enters === 1) {
                line = current
            } else {
                multiline = true
            }
            pieces.push('\n')
        } else if (token.type === 'paste') {
            if (HAS_LINE_BREAK.test(token.text) || enters) {
                multiline = true
            }
            pieces.push(token.text)
        } else if (token.type === 'text') {
            if (enters) {
                multiline = true
            }
            pieces.push(token.text)
        }
        if (!enters && token.type !== 'ignore') {
            ownInput = true
            // Only what is certain to end up on the line as it is
            ownText = token.type === 'text' || token.type === 'paste' && !HAS_CONTROL.test(token.text) ? ownText + token.text : ''
        }
        current = applyToken(current, token)
    }

    if (multiline) {
        return { kind: 'multiline', line: UNKNOWN_LINE, ownInput: true, ownText: '', text: pieces.join(''), next: current }
    }
    if (enters) {
        return { kind: 'enter', line, ownInput, ownText, text: '', next: current }
    }
    return { kind: 'none', line: current, ownInput, ownText: '', text: '', next: current }
}
