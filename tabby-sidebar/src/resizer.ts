export interface ColumnResizerActions {
    /** Width for a column that was `start` pixels wide when its edge has moved by `delta` */
    widthAfter: (start: number, delta: number) => number
    /** Show a width while dragging */
    preview: (width: number) => void
    /** The drag ended with this width; 0 asks for the standard one */
    commit: (width: number) => void
}

/** The draggable edge of the side column. Where and when it is visible is decided in `sidebar.scss`. */
export class ColumnResizer {
    dragging = false

    constructor (private actions: ColumnResizerActions) { }

    attach (): void {
        const content = document.querySelector('app-root .content.main')
        if (!content || content.querySelector(':scope > .sidebar-resizer')) {
            return
        }
        const handle = document.createElement('div')
        handle.className = 'sidebar-resizer'
        handle.addEventListener('pointerdown', event => this.onPointerDown(event, content, handle))
        handle.addEventListener('dblclick', () => this.actions.commit(0))
        content.appendChild(handle)
    }

    private onPointerDown (down: PointerEvent, content: Element, handle: HTMLElement): void {
        const column = content.querySelector(':scope > .tab-bar')
        if (down.button !== 0 || this.dragging || !column) {
            return
        }
        down.preventDefault()
        const start = column.getBoundingClientRect().width
        let width: number|null = null

        this.dragging = true
        handle.classList.add('active')
        handle.setPointerCapture(down.pointerId)
        // Same as during a window resize: panes follow without an animation, terminals reflow less often
        document.body.classList.add('resizing')

        const onMove = (event: PointerEvent) => {
            if (width === null && event.clientX === down.clientX) {
                return
            }
            width = this.actions.widthAfter(start, event.clientX - down.clientX)
            this.actions.preview(width)
        }
        // Also fires when the drag is interrupted, e.g. by the system
        const onEnd = () => {
            handle.removeEventListener('pointermove', onMove)
            this.dragging = false
            handle.classList.remove('active')
            document.body.classList.remove('resizing')
            if (width !== null) {
                this.actions.commit(width)
            }
        }
        handle.addEventListener('pointermove', onMove)
        handle.addEventListener('lostpointercapture', onEnd, { once: true })
    }
}
