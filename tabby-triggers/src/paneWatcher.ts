import { BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'

import { planScan } from './model/backlog'
import { CompiledTrigger, LineMatch, capLine, columnsForRange, matchLine, splitRangeByRows } from './model/matcher'
import { RateLimiter } from './model/rateLimiter'
import { PaneContext } from './model/scope'
import { TriggerSettings } from './model/settings'
import { resolveColor } from './model/trigger'

/* eslint-disable @typescript-eslint/no-type-alias */
type Xterm = XTermFrontend['xterm']
type Marker = ReturnType<Xterm['registerMarker']>
type Decoration = NonNullable<ReturnType<Xterm['registerDecoration']>>
type Buffer = Xterm['buffer']['active']
type BufferType = Buffer['type']
type Cell = NonNullable<ReturnType<NonNullable<ReturnType<Buffer['getLine']>>['getCell']>>
/* eslint-enable @typescript-eslint/no-type-alias */

interface Disposable { dispose: () => void }

/** One decorated row: its marker and what hangs off it */
interface DecoratedRow {
    marker: Marker
    decorations: Decoration[]
}

/** What a pane needs from the rest of the plugin */
export interface WatcherHost {
    readonly settings: TriggerSettings
    readonly generation: number
    triggersFor: (context: PaneContext) => CompiledTrigger[]
    isPaused: (compiled: CompiledTrigger) => boolean
    recordTiming: (compiled: CompiledTrigger, elapsedMs: number) => void
    perform: (watcher: PaneWatcher, compiled: CompiledTrigger, matchedText: string) => void
    /** Runs `callback` where a timer does not start a round of change detection */
    runOutside: (callback: () => void) => void
}

/** Output is examined this long after it stops arriving, or in slices while it keeps coming */
const DEBOUNCE_MS = 40
const IDLE_TIMEOUT_MS = 250
/** Longest stretch of work before the event loop gets its turn */
const SLICE_MS = 6
/** Pause between two stretches, so that catching up never takes more than a fraction of the time */
const SLICE_GAP_MS = 20
/** When output floods, this many of the newest lines are still examined */
const FLOOD_TAIL_LINES = 200
/** ...and this many highlights are kept: every live marker costs a little on each scrolled line */
const FLOOD_KEEP_DECORATIONS = 200

/** Absent outside a browser window, where the tests run */
const idle = typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function' ? window : null

/**
 * Watches one terminal pane. Nothing is done on the output path itself: xterm says when it has
 * parsed something, and a little later the finished lines are read back from its buffer as
 * plain text. A line is finished once the cursor has left it, and it is examined once.
 */
export class PaneWatcher {
    /** The user's switch for this pane; not saved */
    enabled = true
    readonly limiter = new RateLimiter()

    private active = false
    /** False until what was queued for the terminal before this watcher existed has been parsed */
    private ready = false
    private triggers: CompiledTrigger[] = []
    private generation = -1
    /** First line not examined yet, per buffer; a marker moves with the text as it scrolls */
    private positions: Record<BufferType, Marker|null> = { normal: null, alternate: null }
    /**
     * Set when the cursor went back up: how far output had been examined before. Lines above it
     * are looked at a second time, which may repaint them but must not notify, ring or mark again.
     */
    private seenUntil: Record<BufferType, Marker|null> = { normal: null, alternate: null }
    private rows = new Set<DecoratedRow>()
    private decorationCount = 0
    private scheduled = false
    private timer: ReturnType<typeof setTimeout>|null = null
    private idleHandle: number|null = null
    private disposed = false
    private subscriptions: Disposable[] = []
    private cell?: Cell

    constructor (
        public readonly tab: BaseTerminalTabComponent<any>,
        private xterm: Xterm,
        private context: PaneContext,
        private host: WatcherHost,
    ) {
        this.subscriptions.push(
            xterm.onWriteParsed(() => this.schedule()),
            xterm.buffer.onBufferChange(() => this.onBufferChange()),
        )
        // A restored session's old screen is written to the terminal just before the watcher is
        // made and parsed just after. It is not new output: wait until it is through, then start.
        xterm.write('', () => {
            this.ready = true
            this.refresh()
        })
    }

    get highlightCount (): number {
        return this.decorationCount
    }

    /** Whether triggers are running here right now */
    get isActive (): boolean {
        return this.active
    }

    /** Call after the triggers, the options or `enabled` changed */
    refresh (): void {
        if (this.disposed) {
            return
        }
        if (this.generation !== this.host.generation) {
            this.generation = this.host.generation
            this.triggers = this.host.triggersFor(this.context)
            this.limiter.retain(this.triggers.flatMap(x => [`notify:${x.trigger.id}`, `bell:${x.trigger.id}`]))
        }
        const active = this.ready && this.enabled && this.host.settings.enabled && this.triggers.length > 0
        if (active && !this.active) {
            // Starts with what is printed from now on; what is already on screen is left alone
            this.startHere()
        } else if (!active && this.active) {
            this.dropPositions()
        }
        this.active = active
    }

    clearHighlights (): void {
        this.trimDecorations(0)
    }

    dispose (): void {
        this.disposed = true
        this.active = false
        if (this.timer !== null) {
            clearTimeout(this.timer)
        }
        if (this.idleHandle !== null) {
            idle?.cancelIdleCallback(this.idleHandle)
        }
        for (const subscription of this.subscriptions) {
            subscription.dispose()
        }
        this.subscriptions = []
        this.dropPositions()
        try {
            this.trimDecorations(0)
        } catch {
            // The terminal is being torn down and takes its decorations with it
        }
        this.limiter.clear()
    }

    private schedule (delay = DEBOUNCE_MS): void {
        if (!this.active || this.scheduled || this.disposed) {
            return
        }
        this.scheduled = true
        this.host.runOutside(() => {
            this.timer = setTimeout(() => {
                this.timer = null
                if (idle) {
                    // The timeout matters while output keeps the window busy, and in a hidden window
                    this.idleHandle = idle.requestIdleCallback(() => {
                        this.idleHandle = null
                        this.run()
                    }, { timeout: IDLE_TIMEOUT_MS })
                } else {
                    this.run()
                }
            }, delay)
        })
    }

    private run (): void {
        this.scheduled = false
        if (this.disposed) {
            return
        }
        try {
            this.refresh()
            if (this.active && this.scan()) {
                this.schedule(SLICE_GAP_MS)
            }
        } catch {
            // A terminal that is going away, or an xterm API that changed: never take the tab down.
            // Deliberately silent: an error object here could carry terminal text into the log.
            this.dropPositions()
            this.active = false
        }
    }

    private onBufferChange (): void {
        // The alternate screen starts empty each time, and its marker went with the old one
        this.positions.alternate?.dispose()
        this.positions.alternate = null
        this.seenUntil.alternate?.dispose()
        this.seenUntil.alternate = null
        if (this.active && this.xterm.buffer.active.type === 'alternate' && !this.host.settings.skipAlternateScreen) {
            this.startHere()
        }
    }

    private startHere (): void {
        const type = this.xterm.buffer.active.type
        this.positions[type]?.dispose()
        this.positions[type] = this.xterm.registerMarker(0)
    }

    private dropPositions (): void {
        this.positions.normal?.dispose()
        this.positions.alternate?.dispose()
        this.positions = { normal: null, alternate: null }
        this.seenUntil.normal?.dispose()
        this.seenUntil.alternate?.dispose()
        this.seenUntil = { normal: null, alternate: null }
    }

    /** @returns true when there is more to do and the time slice ran out */
    private scan (): boolean {
        const settings = this.host.settings
        const buffer = this.xterm.buffer.active
        const type = buffer.type
        if (type === 'alternate' && settings.skipAlternateScreen) {
            // Full-screen programs redraw in place; the normal screen's place is kept for later
            return false
        }
        const cursor = buffer.baseY + buffer.cursorY
        let marker = this.positions[type]
        if (!marker) {
            this.startHere()
            return false
        }
        // A marker whose line scrolled out of the buffer is disposed by xterm
        const lost = marker.line < 0
        let start = lost ? 0 : marker.line
        if (start > cursor) {
            // The cursor went back up: the screen was cleared, or a program is redrawing part
            // of it. Which lines changed is not known, so the visible screen down to the cursor
            // is examined afresh, without its old highlights.
            start = Math.min(cursor, buffer.baseY)
            this.dropHighlightsFrom(start)
            // The old place becomes the line up to which nothing is new. An erase disposes the
            // markers in what it erased, so after a cleared screen this is gone and lines count again.
            if ((this.seenUntil[type]?.line ?? -1) < 0) {
                this.seenUntil[type]?.dispose()
                this.seenUntil[type] = marker
            } else {
                marker.dispose()
            }
            marker = this.xterm.registerMarker(start - cursor)
            this.positions[type] = marker
        }
        // -1 once xterm disposed it
        const seenUntil = this.seenUntil[type]?.line ?? -1
        const plan = planScan(start, cursor, settings.maxBacklogLines, FLOOD_TAIL_LINES, lost)
        // While output floods nobody reads it, and every live highlight slows the terminal down a
        // little on each line that scrolls: most are let go, and only what would be on screen
        // if the flood stopped right now is painted
        const flooding = plan.skipped > 0
        if (flooding) {
            this.trimDecorations(Math.min(FLOOD_KEEP_DECORATIONS, settings.maxDecorations))
        }
        const highlightFrom = type !== 'normal' ? Infinity : flooding ? cursor - this.xterm.rows : 0

        const maxRows = Math.max(1, Math.ceil(settings.maxLineLength / Math.max(1, this.xterm.cols)))
        const deadline = performance.now() + SLICE_MS
        let row = plan.from
        let examined = 0
        let more = false
        while (row < cursor) {
            // A line wrapped by the terminal is one line; an absurdly long one is taken in pieces
            let last = row
            while (last < cursor && last - row + 1 < maxRows && buffer.getLine(last + 1)?.isWrapped) {
                last++
            }
            if (last >= cursor) {
                // The cursor is still on it: not finished
                break
            }
            this.examine(buffer, row, last, cursor, settings, row >= highlightFrom, row < seenUntil)
            row = last + 1
            if ((++examined & 7) === 0 && performance.now() > deadline) {
                more = row < cursor
                break
            }
        }
        this.trimDecorations(settings.maxDecorations)

        if (seenUntil >= 0 && row >= seenUntil) {
            this.seenUntil[type]?.dispose()
            this.seenUntil[type] = null
        }
        if (lost || marker.line !== row) {
            marker.dispose()
            this.positions[type] = this.xterm.registerMarker(row - cursor)
        }
        return more
    }

    private examine (buffer: Buffer, first: number, last: number, cursor: number, settings: TriggerSettings, canHighlight: boolean, seenBefore: boolean): void {
        const rowTexts: string[] = []
        let length = 0
        for (let row = first; row <= last && length < settings.maxLineLength; row++) {
            const line = buffer.getLine(row)
            if (!line) {
                break
            }
            // Only the last row is trimmed, so that offsets into the joined text map back to columns
            const text = line.translateToString(row === last)
            rowTexts.push(text)
            length += text.length
        }
        const text = capLine(rowTexts.join(''), settings.maxLineLength)
        if (!/\S/.test(text)) {
            return
        }
        let decorated: Map<number, DecoratedRow>|null = null
        for (const compiled of this.triggers) {
            if (this.host.isPaused(compiled)) {
                continue
            }
            const subject = compiled.lineLimit ? capLine(text, compiled.lineLimit) : text
            const started = performance.now()
            const match = matchLine(compiled.regex, subject, settings.maxMatchesPerLine)
            this.host.recordTiming(compiled, performance.now() - started)
            if (!match) {
                continue
            }
            if (canHighlight && compiled.trigger.highlight.enabled && settings.maxDecorations > 0) {
                decorated ??= new Map()
                this.highlight(buffer, compiled, match, first, rowTexts, cursor, settings, decorated)
            }
            if (!seenBefore) {
                this.host.perform(this, compiled, match.first)
            }
        }
    }

    private highlight (
        buffer: Buffer,
        compiled: CompiledTrigger,
        match: LineMatch,
        first: number,
        rowTexts: string[],
        cursor: number,
        settings: TriggerSettings,
        decorated: Map<number, DecoratedRow>,
    ): void {
        const style = compiled.trigger.highlight
        const foreground = resolveColor(style.foreground) ?? undefined
        const background = resolveColor(style.background) ?? undefined
        if (!foreground && !background) {
            return
        }
        const paint = (row: number, x: number, width: number): void => {
            if (width < 1 || x < 0 || x >= this.xterm.cols) {
                return
            }
            let entry = decorated.get(row)
            if (!entry) {
                const created: DecoratedRow = { marker: this.xterm.registerMarker(row - cursor), decorations: [] }
                created.marker.onDispose(() => this.forget(created))
                this.rows.add(created)
                decorated.set(row, created)
                entry = created
            }
            const decoration = this.xterm.registerDecoration({
                marker: entry.marker,
                x,
                width: Math.min(width, this.xterm.cols - x),
                foregroundColor: foreground,
                backgroundColor: background,
                layer: 'bottom',
                overviewRulerOptions: settings.overviewRuler ? { color: background ?? foreground!, position: 'right' } : undefined,
            })
            if (decoration) {
                entry.decorations.push(decoration)
                this.decorationCount++
            }
        }

        if (style.wholeLine) {
            for (let i = 0; i < rowTexts.length; i++) {
                paint(first + i, 0, this.xterm.cols)
            }
            return
        }
        const rowLengths = rowTexts.map(x => x.length)
        const cells = new Map<number, number[]>()
        for (const range of match.ranges) {
            for (const segment of splitRangeByRows(rowLengths, range)) {
                let lengths = cells.get(segment.row)
                if (!lengths) {
                    lengths = this.cellLengths(buffer, first + segment.row)
                    cells.set(segment.row, lengths)
                }
                const columns = columnsForRange(lengths, segment.start, segment.end)
                if (columns) {
                    paint(first + segment.row, columns.x, columns.width)
                }
            }
        }
    }

    /** For each column of a row, how many UTF-16 units it put into `translateToString()` */
    private cellLengths (buffer: Buffer, row: number): number[] {
        const line = buffer.getLine(row)
        const lengths: number[] = []
        if (!line) {
            return lengths
        }
        for (let x = 0; x < line.length; x++) {
            this.cell = line.getCell(x, this.cell)
            if (!this.cell) {
                break
            }
            // An empty cell reads back as one space; the second half of a wide character as nothing
            lengths.push(this.cell.getWidth() === 0 ? 0 : this.cell.getChars().length || 1)
        }
        return lengths
    }

    private forget (row: DecoratedRow): void {
        if (this.rows.delete(row)) {
            this.decorationCount -= row.decorations.length
        }
    }

    /** Drops the oldest highlights until at most `keep` are left */
    private trimDecorations (keep: number): void {
        if (this.decorationCount <= keep) {
            return
        }
        // Oldest first; deleting from a Set while walking it is fine
        for (const row of this.rows) {
            if (this.decorationCount <= keep) {
                break
            }
            this.discard(row)
        }
    }

    /** Drops the highlights on `line` and below */
    private dropHighlightsFrom (line: number): void {
        for (const row of this.rows) {
            if (row.marker.line >= line) {
                this.discard(row)
            }
        }
    }

    private discard (row: DecoratedRow): void {
        this.forget(row)
        // The decorations first, while the marker still knows its line: xterm finds a decoration
        // in its list by that line, and one whose marker went first can stay behind in the list
        for (const decoration of row.decorations) {
            decoration.dispose()
        }
        row.marker.dispose()
    }
}
