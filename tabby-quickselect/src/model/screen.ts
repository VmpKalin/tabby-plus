// What is on the screen, as text with a way back to the cells. Pure module.

/** One terminal cell: its text (empty when nothing was written there) and how many columns it takes (0, 1 or 2) */
export interface CellLike {
    chars: string
    width: number
}

/** One row of the terminal grid, cut after its last written cell */
export interface ScreenRow {
    text: string
    /** For each UTF-16 unit of `text`: the column its cell starts at */
    cols: number[]
    /** For each UTF-16 unit of `text`: the width of its cell in columns */
    widths: number[]
    /** The row continues the one above (soft wrap) */
    wrapped: boolean
}

/** Rows joined at soft wraps: what the program printed as one line */
export interface LogicalLine {
    text: string
    /** For each UTF-16 unit of `text`: its row, relative to the top of the viewport (may be off screen) */
    rows: number[]
    cols: number[]
    widths: number[]
}

/** A run of cells in one row; `endCol` is exclusive */
export interface Segment {
    row: number
    startCol: number
    endCol: number
}

/**
 * Wide characters take two cells: the second one has width 0 and no text, so it is skipped and
 * the string index and the column drift apart. Cells nothing was written to read as spaces;
 * the ones after the last written cell are dropped, so a soft-wrapped row joins the next one
 * without a gap (xterm leaves the last cell empty when a wide character did not fit).
 */
export function rowFromCells (cells: readonly CellLike[], wrapped: boolean): ScreenRow {
    let last = cells.length - 1
    while (last >= 0 && (!cells[last].chars || cells[last].width === 0)) {
        last--
    }
    let text = ''
    const cols: number[] = []
    const widths: number[] = []
    for (let x = 0; x <= last; x++) {
        const cell = cells[x]
        if (cell.width === 0) {
            continue
        }
        const chars = cell.chars || ' '
        text += chars
        // One entry per UTF-16 unit, not per code point
        cols.push(...Array.from({ length: chars.length }, () => x))
        widths.push(...Array.from({ length: chars.length }, () => cell.width))
    }
    return { text, cols, widths, wrapped }
}

/** `firstRow` is the viewport row of `rows[0]`: negative when rows above the screen were read to complete a wrapped line */
export function joinRows (rows: readonly ScreenRow[], firstRow = 0): LogicalLine[] {
    const lines: LogicalLine[] = []
    let current: LogicalLine|null = null
    rows.forEach((row, index) => {
        if (!current || !row.wrapped) {
            current = { text: '', rows: [], cols: [], widths: [] }
            lines.push(current)
        }
        current.text += row.text
        for (let i = 0; i < row.text.length; i++) {
            current.rows.push(firstRow + index)
            current.cols.push(row.cols[i])
            current.widths.push(row.widths[i])
        }
    })
    return lines
}

/** The cells of `line.text[start, end)`, one segment per row, only rows `0 <= row < visibleRows` */
export function segmentsOf (line: LogicalLine, start: number, end: number, visibleRows: number): Segment[] {
    const segments: Segment[] = []
    let current: Segment|null = null
    for (let i = start; i < end && i < line.text.length; i++) {
        const row = line.rows[i]
        if (row < 0 || row >= visibleRows) {
            current = null
            continue
        }
        const col = line.cols[i]
        const endCol = col + Math.max(1, line.widths[i])
        if (current && current.row === row) {
            current.endCol = Math.max(current.endCol, endCol)
        } else {
            current = { row, startCol: col, endCol }
            segments.push(current)
        }
    }
    return segments
}

/** Plain text as lines, one cell per UTF-16 unit: for trying patterns out away from a terminal */
export function linesFromText (text: string, maxLines = 200): LogicalLine[] {
    return text.split(/\r?\n/).slice(0, maxLines).map((line, row) => ({
        text: line,
        rows: Array.from(line, () => row),
        cols: Array.from(line, (_, index) => index),
        widths: Array.from(line, () => 1),
    }))
}
