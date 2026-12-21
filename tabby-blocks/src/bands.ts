import { Subscription } from 'rxjs'
import { XTermFrontend } from 'tabby-terminal'

import { BandSegment, BlockTracker } from './tracker'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type XTerm = XTermFrontend['xterm']

/**
 * The coloured bands along the output of blocks. xterm only draws a decoration while its marker
 * line is in the viewport, so a decoration as tall as the output would vanish as soon as the
 * prompt line scrolls out of view. Instead one layer per terminal holds a few absolutely placed
 * elements - one per block on screen - and is redrawn after xterm renders. It costs nothing while
 * output is written but not shown, needs no extra markers, ignores the mouse and changes no cell.
 */
export class BandOverlay {
    private container: HTMLElement|null = null
    private elements = new Map<number, HTMLElement>()
    private lastKey = ''
    private subscriptions: Subscription[] = []
    private renderHandler: { dispose: () => void }
    private frame: number|null = null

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

    private schedule (): void {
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
        try {
            segments = this.tracker.bandSegments()
        } catch {
            // Drawn again with the next render
        }
        const screen = this.xterm.element?.querySelector<HTMLElement>('.xterm-screen')
        if (!screen) {
            return
        }
        const height = segments.length ? this.cellHeight(screen) : 0
        const key = `${height}|${segments.map(x => `${x.id}:${x.top}:${x.rows}:${x.type}`).join(',')}`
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
        const seen = new Set<number>()
        for (const segment of segments) {
            seen.add(segment.id)
            let element = this.elements.get(segment.id)
            if (!element) {
                element = screen.ownerDocument.createElement('div')
                element.className = 'tabby-blocks-band'
                this.container.appendChild(element)
                this.elements.set(segment.id, element)
            }
            element.style.top = `${segment.top * height}px`
            element.style.height = `${segment.rows * height}px`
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
}
