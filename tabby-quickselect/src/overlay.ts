import type { Terminal } from '@xterm/xterm'
import { LabelledMatch } from './model/labels'

export interface OverlayOptions {
    dim: boolean
    open: boolean
    status: string
}

interface Chip {
    label: string
    element: HTMLElement
    typed: HTMLElement
    rest: HTMLElement
    segments: HTMLElement[]
}

/**
 * Labels over the terminal, as a layer of plain DOM elements on top of the screen: xterm's own
 * decorations are not drawn in the alternate buffer, and a layer of our own does not care which
 * renderer (WebGL, canvas or DOM) paints the text below. Everything on it is set as text, never
 * as markup: the labelled strings come from terminal output.
 */
export class HintOverlay {
    private root: HTMLElement
    private chips: Chip[] = []
    private geometry: string

    constructor (private xterm: Terminal, matches: readonly LabelledMatch[], options: OverlayOptions) {
        const host = xterm.element
        const screen = host?.querySelector<HTMLElement>('.xterm-screen')
        if (!host || !screen) {
            throw new Error('The terminal is not on screen')
        }
        const hostRect = host.getBoundingClientRect()
        const screenRect = screen.getBoundingClientRect()
        const cellWidth = screenRect.width / xterm.cols
        const cellHeight = screenRect.height / xterm.rows
        if (!(cellWidth > 0) || !(cellHeight > 0)) {
            throw new Error('The terminal has no size')
        }
        this.geometry = this.measure()

        const root = document.createElement('div')
        root.className = 'quickselect-overlay'
        root.classList.toggle('quickselect-dim', options.dim)
        root.classList.toggle('quickselect-open', options.open)
        root.style.left = `${screenRect.left - hostRect.left}px`
        root.style.top = `${screenRect.top - hostRect.top}px`
        root.style.width = `${screenRect.width}px`
        root.style.height = `${screenRect.height}px`
        root.style.fontFamily = xterm.options.fontFamily ?? 'monospace'
        root.style.fontSize = `${xterm.options.fontSize ?? 14}px`
        root.style.lineHeight = `${cellHeight}px`

        for (const match of matches) {
            const segments = match.segments.map(segment => {
                const element = document.createElement('div')
                element.className = 'quickselect-match'
                element.style.left = `${segment.startCol * cellWidth}px`
                element.style.top = `${segment.row * cellHeight}px`
                element.style.width = `${(segment.endCol - segment.startCol) * cellWidth}px`
                element.style.height = `${cellHeight}px`
                root.appendChild(element)
                return element
            })
            const anchor = match.segments[0]
            const element = document.createElement('div')
            element.className = 'quickselect-label'
            // Stay inside the screen when the match starts in the last columns
            const column = Math.max(0, Math.min(anchor.startCol, xterm.cols - match.label.length))
            element.style.left = `${column * cellWidth}px`
            element.style.top = `${anchor.row * cellHeight}px`
            element.style.height = `${cellHeight}px`
            element.style.minWidth = `${match.label.length * cellWidth}px`
            const typed = document.createElement('span')
            typed.className = 'quickselect-typed'
            const rest = document.createElement('span')
            rest.textContent = match.label
            element.append(typed, rest)
            this.chips.push({ label: match.label, element, typed, rest, segments })
        }
        // Labels after the highlights, so no highlight covers a label
        for (const chip of this.chips) {
            root.appendChild(chip.element)
        }

        const status = document.createElement('div')
        status.className = 'quickselect-status'
        status.textContent = options.status
        root.appendChild(status)

        host.appendChild(root)
        this.root = root
    }

    /** Only the labels that start with what was typed stay */
    setTyped (typed: string): void {
        for (const chip of this.chips) {
            const visible = chip.label.startsWith(typed)
            chip.element.style.display = visible ? '' : 'none'
            for (const segment of chip.segments) {
                segment.style.display = visible ? '' : 'none'
            }
            chip.typed.textContent = visible ? typed : ''
            chip.rest.textContent = visible ? chip.label.slice(typed.length) : chip.label
        }
    }

    /** The terminal moved, changed size or font since the labels were placed */
    isStale (): boolean {
        return !this.root.isConnected || this.measure() !== this.geometry
    }

    dispose (): void {
        this.root.remove()
        this.chips = []
    }

    private measure (): string {
        const rect = this.xterm.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
        return rect ? [rect.left, rect.top, rect.width, rect.height].map(x => Math.round(x)).join(',') : ''
    }
}
