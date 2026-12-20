import { ActivePattern, Match, scan } from '../src/model/matcher.ts'
import { BUILTIN_PATTERNS } from '../src/model/patterns.ts'
import { buildPatterns } from '../src/model/settings.ts'
import { CellLike, LogicalLine, ScreenRow, joinRows, rowFromCells } from '../src/model/screen.ts'

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/

/** Lays text out the way a terminal does: wide characters take two cells, the rest of the row is empty */
export function cells (text: string, cols: number): CellLike[] {
    const row: CellLike[] = []
    for (const char of text) {
        if (WIDE.test(char)) {
            row.push({ chars: char, width: 2 }, { chars: '', width: 0 })
        } else {
            row.push({ chars: char, width: 1 })
        }
    }
    while (row.length < cols) {
        row.push({ chars: '', width: 1 })
    }
    return row
}

export function row (text: string, cols = 80, wrapped = false): ScreenRow {
    return rowFromCells(cells(text, cols), wrapped)
}

/** Each string is a row; a leading `\\` marks a row that continues the one above */
export function screen (rows: string[], cols = 80): LogicalLine[] {
    return joinRows(rows.map(x => x.startsWith('\\') ? row(x.slice(1), cols, true) : row(x, cols)))
}

export function only (...ids: string[]): ActivePattern[] {
    const switches = Object.fromEntries(BUILTIN_PATTERNS.map(x => [x.id, ids.includes(x.id)]))
    return buildPatterns(switches, []).patterns
}

export function find (text: string|string[], patterns: ActivePattern[], cols = 200): Match[] {
    const rows = typeof text === 'string' ? [text] : text
    return scan(screen(rows, cols), patterns, rows.length).matches
}

/** The texts one pattern picks out of a line, left to right */
export function texts (id: string, text: string): string[] {
    return find(text, only(id)).sort((a, b) => a.start - b.start).map(x => x.text)
}

export const ALL = buildPatterns({}, []).patterns
