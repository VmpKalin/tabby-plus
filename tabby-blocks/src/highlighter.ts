import { Subscription } from 'rxjs'
import { XTermFrontend } from 'tabby-terminal'

import { MAX_HIGHLIGHT_LENGTH, HighlightedLine, TokenKind, highlightLine } from './model/highlight'
import { BlockTracker } from './tracker'

/* eslint-disable @typescript-eslint/no-type-alias */
type XTerm = XTermFrontend['xterm']
type Marker = ReturnType<XTerm['registerMarker']>
type Theme = NonNullable<XTerm['options']['theme']>
/* eslint-enable @typescript-eslint/no-type-alias */

/** Colours come from the terminal's own scheme, so they fit light and dark ones */
const COLORS: Record<TokenKind, { from: (keyof Theme)[], fallback: string }> = {
    error: { from: ['brightRed', 'red'], fallback: '#f85149' },
    warning: { from: ['brightYellow', 'yellow'], fallback: '#d29922' },
    success: { from: ['brightGreen', 'green'], fallback: '#3fb950' },
    info: { from: ['brightBlue', 'blue'], fallback: '#58a6ff' },
    dim: { from: ['brightBlack'], fallback: '#7f8c98' },
    key: { from: ['brightBlue', 'blue'], fallback: '#79c0ff' },
    string: { from: ['green', 'brightGreen'], fallback: '#7ee787' },
    number: { from: ['brightMagenta', 'magenta'], fallback: '#d2a8ff' },
    literal: { from: ['brightMagenta', 'magenta'], fallback: '#d2a8ff' },
    link: { from: ['brightCyan', 'cyan'], fallback: '#56d4dd' },
    heading: { from: ['brightCyan', 'cyan'], fallback: '#56d4dd' },
}

/** Wait this long after the last change, but while output keeps coming no longer than the second */
const QUIET_MS = 60
const LATEST_MS = 300

interface PaintedRow {
    marker: Marker
    text: string
    level: HighlightedLine['level']
}

/**
 * Colours the output that is on screen. Only the rows of the viewport are looked at, and only
 * cells for which the program chose no colour. The buffer is not touched: copying, searching and
 * recording get the text as it was printed.
 */
export class OutputHighlighter {
    /** Rows on screen that have been looked at, by buffer line */
    private rows: PaintedRow[] = []
    private timer: ReturnType<typeof setTimeout>|null = null
    private waitingSince = 0
    private handlers: { dispose: () => void }[]
    private subscription: Subscription
    private themeKey = ''
    private disposed = false

    constructor (
        private xterm: XTerm,
        private tracker: BlockTracker,
        private enabled: () => boolean,
        private changed: () => void,
    ) {
        this.handlers = [
            xterm.onWriteParsed(() => this.schedule()),
            xterm.onScroll(() => this.schedule()),
            xterm.onResize(() => {
                this.clear()
                this.schedule()
            }),
            xterm.onRender(() => {
                // Scrolling by mouse only shows up here
                if (this.xterm.buffer.active.viewportY !== this.lastTop) {
                    this.schedule()
                }
            }),
        ]
        this.subscription = tracker.changed$.subscribe(() => this.schedule())
    }

    private lastTop = -1

    dispose (): void {
        this.disposed = true
        if (this.timer !== null) {
            clearTimeout(this.timer)
        }
        this.subscription.unsubscribe()
        for (const handler of this.handlers) {
            handler.dispose()
        }
        this.clear()
    }

    /** Settings changed */
    refresh (): void {
        this.clear()
        this.schedule()
    }

    /** Rows of the viewport, from 0, that report a problem */
    levelRows (): { row: number, level: 'error'|'warning' }[] {
        const buffer = this.xterm.buffer.active
        if (buffer.type !== 'normal') {
            return []
        }
        const result: { row: number, level: 'error'|'warning' }[] = []
        for (const { marker, level } of this.rows) {
            const row = marker.line - buffer.viewportY
            if (level && marker.line >= 0 && row >= 0 && row < this.xterm.rows) {
                result.push({ row, level })
            }
        }
        return result
    }

    private schedule (): void {
        if (this.disposed) {
            return
        }
        const now = Date.now()
        if (this.timer === null) {
            this.waitingSince = now
        } else {
            clearTimeout(this.timer)
        }
        const delay = Math.max(0, Math.min(QUIET_MS, this.waitingSince + LATEST_MS - now))
        this.timer = setTimeout(() => {
            this.timer = null
            try {
                this.update()
            } catch (error) {
                console.warn('Command blocks: could not colour the output:', error instanceof Error ? error.message : 'error')
            }
        }, delay)
    }

    private clear (): void {
        // Decorations go with their marker
        for (const row of this.rows) {
            row.marker.dispose()
        }
        this.rows = []
    }

    update (): void {
        const buffer = this.xterm.buffer.active
        this.lastTop = buffer.viewportY
        if (!this.enabled() || buffer.type !== 'normal') {
            this.clear()
            return
        }
        const theme = this.xterm.options.theme ?? {}
        const themeKey = `${theme.background}${theme.brightRed}${theme.brightBlue}${theme.green}${theme.brightBlack}`
        if (themeKey !== this.themeKey) {
            this.themeKey = themeKey
            this.clear()
        }

        const top = buffer.viewportY
        const bottom = Math.min(top + this.xterm.rows, buffer.length)
        const cursor = buffer.baseY + buffer.cursorY
        const skip = new Set<number>()
        for (const segment of this.tracker.commandSegments()) {
            for (let row = 0; row < segment.rows; row++) {
                skip.add(top + segment.top + row)
            }
        }
        const known = new Map<number, PaintedRow>()
        for (const row of this.rows) {
            if (row.marker.isDisposed || row.marker.line < top || row.marker.line >= bottom || known.has(row.marker.line)) {
                row.marker.dispose()
            } else {
                known.set(row.marker.line, row)
            }
        }
        const next: PaintedRow[] = []
        let changed = this.rows.length !== known.size

        let line = top
        // A line that began above the viewport is read from its start
        while (line > 0 && top - line < 30 && buffer.getLine(line)?.isWrapped) {
            line--
        }
        while (line < bottom) {
            let end = line + 1
            while (end < buffer.length && end - line < 60 && buffer.getLine(end)?.isWrapped) {
                end++
            }
            // The row with the cursor is a prompt or not finished yet
            const usable = !skip.has(line) && !(cursor >= line && cursor < end)
            if (usable) {
                changed = this.paintLine(line, end, top, bottom, known, next) || changed
            }
            line = end
        }
        for (const row of known.values()) {
            row.marker.dispose()
            changed = true
        }
        this.rows = next
        if (changed) {
            this.changed()
        }
    }

    /** Colours one logical line, rows `first` to `end`. Rows that look the same as before are kept. */
    private paintLine (first: number, end: number, top: number, bottom: number, known: Map<number, PaintedRow>, next: PaintedRow[]): boolean {
        const buffer = this.xterm.buffer.active
        const texts: string[] = []
        for (let line = first; line < end; line++) {
            texts.push(buffer.getLine(line)?.translateToString(false) ?? '')
        }
        const text = texts.join('')
        const visible: number[] = []
        for (let line = Math.max(first, top); line < Math.min(end, bottom); line++) {
            visible.push(line)
        }
        if (visible.every(line => known.get(line)?.text === text)) {
            for (const line of visible) {
                next.push(known.get(line)!)
                known.delete(line)
            }
            return false
        }
        if (!text.trim()) {
            return false
        }

        const { tokens, level } = highlightLine(text)
        const cursor = buffer.baseY + buffer.cursorY
        const cell = buffer.getNullCell()
        let offset = 0
        let index = 0
        for (let line = first; line < end && offset < MAX_HIGHLIGHT_LENGTH; line++) {
            const row = buffer.getLine(line)
            if (!row) {
                break
            }
            if (line < top || line >= bottom) {
                offset += texts[line - first].length
                continue
            }
            known.get(line)?.marker.dispose()
            known.delete(line)
            const marker = this.xterm.registerMarker(line - cursor)
            next.push({ marker, text, level })

            // Runs of cells of one kind. A wide character has two cells but may have one or two characters.
            let runStart = 0
            let runKind: TokenKind|null = null
            const flush = (column: number) => {
                if (runKind && column > runStart) {
                    this.xterm.registerDecoration({ marker, x: runStart, width: column - runStart, foregroundColor: this.color(runKind), layer: 'bottom' })
                }
            }
            for (let column = 0; column < row.length; column++) {
                row.getCell(column, cell)
                const width = cell.getWidth()
                if (width === 0) {
                    continue
                }
                while (index < tokens.length && tokens[index].end <= offset) {
                    index++
                }
                const token = index < tokens.length && tokens[index].start <= offset ? tokens[index] : null
                // What the program coloured itself stays as it is
                const kind = token && cell.isFgDefault() && cell.isBgDefault() && !cell.isInverse() ? token.kind : null
                if (kind !== runKind) {
                    flush(column)
                    runStart = column
                    runKind = kind
                }
                offset += cell.getChars().length || 1
            }
            flush(row.length)
        }
        return true
    }

    private color (kind: TokenKind): string {
        const theme = this.xterm.options.theme ?? {}
        const { from, fallback } = COLORS[kind]
        for (const name of from) {
            const value = theme[name]
            // Decorations take #RRGGBB only. "Bright black" is the background in some schemes
            if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) && value.toLowerCase() !== theme.background?.toLowerCase().substring(0, 7)) {
                return value
            }
        }
        return fallback
    }
}
