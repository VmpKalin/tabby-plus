import type { Terminal } from '@xterm/xterm'
import { CellLike, ScreenRow, rowFromCells } from './model/screen'

/** Rows read beyond each edge of the screen to complete a line that wraps across it */
const MAX_EXTRA_ROWS = 40

export interface Viewport {
    rows: ScreenRow[]
    /** Viewport row of `rows[0]`: zero or negative */
    firstRow: number
    visibleRows: number
}

/** What is on screen now, in whichever buffer is shown (also the alternate one of vim or less) and at the scroll position the user is at */
export function readViewport (xterm: Terminal): Viewport {
    const buffer = xterm.buffer.active
    const top = buffer.viewportY
    let first = 0
    while (first > -MAX_EXTRA_ROWS && top + first > 0 && buffer.getLine(top + first)?.isWrapped) {
        first--
    }
    let last = xterm.rows - 1
    while (last < xterm.rows - 1 + MAX_EXTRA_ROWS && buffer.getLine(top + last + 1)?.isWrapped) {
        last++
    }
    const rows: ScreenRow[] = []
    const cell = buffer.getNullCell()
    for (let y = first; y <= last; y++) {
        const line = buffer.getLine(top + y)
        const cells: CellLike[] = []
        if (line) {
            for (let x = 0; x < line.length; x++) {
                const current = line.getCell(x, cell)
                cells.push(current ? { chars: current.getChars(), width: current.getWidth() } : { chars: '', width: 1 })
            }
        }
        rows.push(rowFromCells(cells, line?.isWrapped ?? false))
    }
    return { rows, firstRow: first, visibleRows: xterm.rows }
}

/**
 * Changes whenever the picture the labels were made for is gone: new output on a visible row,
 * a scroll, a resize, the other buffer. Cheap enough to take several times a second.
 */
export function viewportSignature (xterm: Terminal): string {
    const buffer = xterm.buffer.active
    const parts = [buffer.type, String(buffer.viewportY), String(xterm.cols), String(xterm.rows)]
    for (let y = 0; y < xterm.rows; y++) {
        parts.push(buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? '')
    }
    return parts.join('\n')
}
