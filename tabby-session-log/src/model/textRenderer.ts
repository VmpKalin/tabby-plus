/**
 * Turns raw terminal output into plain text lines.
 *
 * This is a line renderer, not a terminal emulator: it knows one line and a cursor column.
 * Escape sequences (CSI, OSC, DCS, SOS, PM, APC, 7-bit and C1 forms) are removed; carriage
 * return, backspace, erase-in-line and horizontal cursor moves are applied to the current
 * line, so prompts that redraw themselves and progress bars come out as their final state.
 * Vertical cursor moves are ignored, which is why full-screen programs are skipped
 * (see `pauseInAltScreen`).
 */

export interface TextRendererOptions {
    /** Leave out everything printed while the alternate screen is active */
    pauseInAltScreen: boolean
    /** A line longer than this is cut into several */
    maxLineLength: number
    /** Emitted as a line of its own when the alternate screen is entered and output is paused */
    altScreenMarker: string|null
}

export const DEFAULT_MAX_LINE_LENGTH = 16384

const enum State {
    Ground = 0,
    Escape = 1,
    EscapeIntermediate = 2,
    CSI = 3,
    /** OSC, DCS, SOS, PM, APC: everything up to the terminator is dropped */
    String = 4,
    StringEscape = 5,
}

const ESC = 0x1b
const BEL = 0x07
const CAN = 0x18
const SUB = 0x1a
const MAX_CSI_LENGTH = 64
const ALT_SCREEN_MODES = new Set([47, 1047, 1049])

function isPrintable (c: number): boolean {
    return c >= 0x20 && c !== 0x7f && (c < 0x80 || c > 0x9f)
}

export class TextRenderer {
    /** Whether the program has switched to the alternate screen */
    altScreen = false

    private state = State.Ground
    private line = ''
    private cursor = 0
    private csi = ''
    /** Only an OSC ends at BEL */
    private stringEndsAtBell = false
    private out: string[] = []
    private options: TextRendererOptions

    constructor (options: Partial<TextRendererOptions> = {}) {
        this.options = {
            pauseInAltScreen: true,
            maxLineLength: DEFAULT_MAX_LINE_LENGTH,
            altScreenMarker: null,
            ...options,
        }
        this.options.maxLineLength = Math.max(16, this.options.maxLineLength)
    }

    /** Returns the lines completed by this chunk. A sequence may be split anywhere between chunks. */
    feed (text: string): string[] {
        const length = text.length
        let i = 0
        while (i < length) {
            const c = text.charCodeAt(i)
            switch (this.state) {
                case State.Ground:
                    if (isPrintable(c)) {
                        let end = i + 1
                        while (end < length && isPrintable(text.charCodeAt(end))) {
                            end++
                        }
                        this.print(text.substring(i, end))
                        i = end
                        continue
                    }
                    this.control(c)
                    break
                case State.Escape:
                    this.escape(c)
                    break
                case State.EscapeIntermediate:
                    if (c >= 0x30 && c <= 0x7e) {
                        this.state = State.Ground
                    } else if (c < 0x20 || c > 0x7e) {
                        this.control(c)
                    }
                    break
                case State.CSI:
                    if (c >= 0x20 && c <= 0x3f) {
                        if (this.csi.length < MAX_CSI_LENGTH) {
                            this.csi += text[i]
                        }
                    } else if (c >= 0x40 && c <= 0x7e) {
                        this.state = State.Ground
                        this.dispatchCSI(text[i])
                    } else {
                        this.control(c)
                    }
                    break
                case State.String:
                    if (c === ESC) {
                        this.state = State.StringEscape
                    } else if (c === 0x9c || c === CAN || c === SUB || c === BEL && this.stringEndsAtBell) {
                        this.state = State.Ground
                    }
                    break
                case State.StringEscape:
                    if (c === 0x5c) {
                        this.state = State.Ground
                    } else {
                        // Not a terminator: the string is over anyway and a new sequence starts
                        this.state = State.Escape
                        continue
                    }
                    break
            }
            i++
        }
        const lines = this.out
        this.out = []
        return lines
    }

    /** The unfinished last line, if any. Use when the recording stops. */
    flush (): string|null {
        const line = this.line.trimEnd()
        this.line = ''
        this.cursor = 0
        return line ? line : null
    }

    /**
     * Forgets a half-read sequence and the current line, for after output was skipped. The
     * alternate screen is taken to be off: its exit may have been in what was skipped, and
     * staying muted for good is worse than a few fragments of a full-screen program.
     */
    reset (): void {
        this.state = State.Ground
        this.altScreen = false
        this.line = ''
        this.cursor = 0
        this.csi = ''
    }

    private get muted (): boolean {
        return this.altScreen && this.options.pauseInAltScreen
    }

    private print (run: string): void {
        if (this.muted) {
            return
        }
        const max = this.options.maxLineLength
        if (this.cursor === this.line.length) {
            this.line += run
        } else if (this.cursor > this.line.length) {
            this.line = this.line.padEnd(this.cursor) + run
        } else {
            this.line = this.line.substring(0, this.cursor) + run + this.line.substring(this.cursor + run.length)
        }
        this.cursor += run.length
        while (this.line.length > max) {
            this.out.push(this.line.substring(0, max).trimEnd())
            this.line = this.line.substring(max)
            this.cursor = Math.max(0, this.cursor - max)
        }
    }

    private newLine (): void {
        if (this.muted) {
            return
        }
        this.out.push(this.line.trimEnd())
        this.line = ''
        this.cursor = 0
    }

    /** C0 and C1 controls; they also work in the middle of an escape sequence */
    private control (c: number): void {
        switch (c) {
            case 0x0a:
            case 0x0b:
            case 0x0c:
            case 0x85:
                this.newLine()
                break
            case 0x0d:
                if (!this.muted) {
                    this.cursor = 0
                }
                break
            case 0x08:
                if (!this.muted && this.cursor > 0) {
                    this.cursor--
                }
                break
            case 0x09:
                this.print('\t')
                break
            case ESC:
                this.state = State.Escape
                break
            case CAN:
            case SUB:
                this.state = State.Ground
                break
            case 0x9b:
                this.csi = ''
                this.state = State.CSI
                break
            case 0x9d:
                this.startString(true)
                break
            case 0x90:
            case 0x98:
            case 0x9e:
            case 0x9f:
                this.startString(false)
                break
            default:
                if (c >= 0x80 && this.state !== State.Ground) {
                    // Text in the middle of a sequence: the sequence is broken, drop it
                    this.state = State.Ground
                }
        }
    }

    private startString (endsAtBell: boolean): void {
        this.stringEndsAtBell = endsAtBell
        this.state = State.String
    }

    private escape (c: number): void {
        if (c === 0x5b) {
            this.csi = ''
            this.state = State.CSI
        } else if (c === 0x5d) {
            this.startString(true)
        } else if (c === 0x50 || c === 0x58 || c === 0x5e || c === 0x5f) {
            this.startString(false)
        } else if (c >= 0x20 && c <= 0x2f) {
            this.state = State.EscapeIntermediate
        } else if (c >= 0x30 && c <= 0x7e) {
            this.state = State.Ground
            if (c === 0x45) {
                this.newLine()
            }
        } else if (c !== ESC) {
            this.control(c)
        }
    }

    private dispatchCSI (final: string): void {
        const csi = this.csi
        let body = csi
        let prefix = ''
        if (body && '<=>?'.includes(body[0])) {
            prefix = body[0]
            body = body.substring(1)
        }
        if (!/^[0-9;:]*$/.test(body)) {
            // Has intermediate bytes: none of those sequences move the cursor in a line
            return
        }
        const params = body.split(';').map(x => parseInt(x, 10))
        if (prefix === '?') {
            if (final === 'h' || final === 'l') {
                if (params.some(x => ALT_SCREEN_MODES.has(x))) {
                    this.setAltScreen(final === 'h')
                }
            }
            return
        }
        if (prefix || this.muted) {
            return
        }
        const max = this.options.maxLineLength
        const first = Number.isNaN(params[0]) ? 0 : params[0]
        const count = Math.min(Math.max(first, 1), max)
        switch (final) {
            case 'K':
                if (first === 0) {
                    this.line = this.line.substring(0, this.cursor)
                } else if (first === 1) {
                    const erased = Math.min(this.cursor + 1, this.line.length)
                    this.line = ' '.repeat(erased) + this.line.substring(erased)
                } else if (first === 2) {
                    this.line = ''
                }
                break
            case 'J':
                if (first === 0) {
                    this.line = this.line.substring(0, this.cursor)
                }
                break
            case 'C':
                this.cursor = Math.min(this.cursor + count, max)
                break
            case 'D':
                this.cursor = Math.max(this.cursor - count, 0)
                break
            case 'G':
            case '`':
                this.cursor = count - 1
                break
            case 'P':
                this.line = this.line.substring(0, this.cursor) + this.line.substring(this.cursor + count)
                break
            case '@':
                if (this.cursor < this.line.length) {
                    this.line = (this.line.substring(0, this.cursor) + ' '.repeat(count) + this.line.substring(this.cursor)).substring(0, max)
                }
                break
            case 'X':
                if (this.cursor < this.line.length) {
                    const end = Math.min(this.cursor + count, this.line.length)
                    this.line = this.line.substring(0, this.cursor) + ' '.repeat(end - this.cursor) + this.line.substring(end)
                }
                break
        }
    }

    private setAltScreen (active: boolean): void {
        if (active === this.altScreen) {
            return
        }
        this.altScreen = active
        if (active && this.options.pauseInAltScreen && this.options.altScreenMarker !== null) {
            this.out.push(this.options.altScreenMarker)
        }
    }
}

/** Removes escape sequences from a complete piece of output */
export function stripEscapeSequences (text: string): string {
    const renderer = new TextRenderer({ pauseInAltScreen: false })
    const lines = renderer.feed(text)
    const rest = renderer.flush()
    if (rest !== null) {
        lines.push(rest)
    }
    return lines.join('\n')
}
