import { Subscription } from 'rxjs'
import { XTermFrontend } from 'tabby-terminal'

import { OutputHighlighter } from './highlighter'
import { BandSegment, BlockTracker, CommandSegment } from './tracker'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type XTerm = XTermFrontend['xterm']

/**
 * The bars over command lines and the coloured bands along the output of blocks. xterm only draws a decoration while its marker
 * line is in the viewport, so a decoration as tall as the output would vanish as soon as the
 * prompt line scrolls out of view. Instead one layer per terminal holds a few absolutely placed
 * elements - one per block on screen - and is redrawn after xterm renders. It costs nothing while
 * output is written but not shown, needs no extra markers, ignores the mouse and changes no cell.
 */
export class BandOverlay {
    private container: HTMLElement|null = null
    private elements = new Map<string, HTMLElement>()
    private lastKey = ''
    private subscriptions: Subscription[] = []
    private renderHandler: { dispose: () => void }
    private frame: number|null = null
    /** Its rows with an error or a warning get a tint */
    highlighter: OutputHighlighter|null = null

    constructor (private xterm: XTerm, private tracker: BlockTracker) {
        this.renderHandler = xterm.onRender(() => this.update())
        this.subscriptions.push(tracker.changed$.subscribe(() => this.schedule()))
    }

    dispose (): void {
        this.renderHandler.dispose()
        for (const subscription of this.subscriptions) {
            subscription.unsubscribe()
        }
        if (this.frame !== null) {
            cancelAnimationFrame(this.frame)
        }
        this.container?.remove()
        this.container = null
        this.elements.clear()
    }

    schedule (): void {
        if (this.frame === null && typeof requestAnimationFrame === 'function') {
            this.frame = requestAnimationFrame(() => {
                this.frame = null
                this.update()
            })
        }
    }

    /** Row height in CSS pixels: from xterm's render service (Tabby already reaches into it), else measured */
    private cellHeight (screen: HTMLElement): number {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any
        const fromCore = (this.xterm as any)._core?._renderService?.dimensions?.css?.cell?.height
        if (typeof fromCore === 'number' && fromCore > 0) {
            return fromCore
        }
        return screen.clientHeight / Math.max(1, this.xterm.rows)
    }

    private update (): void {
        let segments: BandSegment[] = []
        let commands: CommandSegment[] = []
        let levels: { row: number, level: 'error'|'warning' }[] = []
        try {
            segments = this.tracker.bandSegments()
            commands = this.tracker.commandSegments()
            levels = this.highlighter?.levelRows() ?? []
        } catch {
            // Drawn again with the next render
        }
        const screen = this.xterm.element?.querySelector<HTMLElement>('.xterm-screen')
        if (!screen) {
            return
        }
        const height = segments.length || commands.length || levels.length ? this.cellHeight(screen) : 0
        const key = `${height}|${segments.map(x => `${x.id}:${x.top}:${x.rows}:${x.type}`).join(',')}|${commands.map(x => `${x.key}:${x.top}:${x.rows}:${x.failed}`).join(',')}|${levels.map(x => `${x.row}${x.level}`).join(',')}`
        if (key === this.lastKey && this.container?.parentElement === screen) {
            return
        }
        this.lastKey = key
        if (!this.container || this.container.parentElement !== screen) {
            this.container?.remove()
            this.container = screen.ownerDocument.createElement('div')
            this.container.className = 'tabby-blocks-bands'
            screen.appendChild(this.container)
            this.elements.clear()
        }
        const seen = new Set<string>()
        for (const { row, level } of levels) {
            const element = this.place(seen, `l${row}`, 'tabby-blocks-level', { top: row, rows: 1 }, height)
            element.dataset.level = level
        }
        for (const segment of commands) {
            const element = this.place(seen, `c${segment.key}`, 'tabby-blocks-command', segment, height)
            element.classList.toggle('tabby-blocks-failed', segment.failed)
        }
        for (const segment of segments) {
            const element = this.place(seen, `o${segment.id}`, 'tabby-blocks-band', segment, height)
            element.style.backgroundColor = segment.color
            element.dataset.type = segment.type
        }
        for (const [id, element] of this.elements) {
            if (!seen.has(id)) {
                element.remove()
                this.elements.delete(id)
            }
        }
    }

    private place (seen: Set<string>, key: string, className: string, rows: { top: number, rows: number }, height: number): HTMLElement {
        seen.add(key)
        let element = this.elements.get(key)
        if (!element) {
            element = this.container!.ownerDocument.createElement('div')
            element.className = className
            this.container!.appendChild(element)
            this.elements.set(key, element)
        }
        element.style.top = `${rows.top * height}px`
        element.style.height = `${rows.rows * height}px`
        return element
    }
}
