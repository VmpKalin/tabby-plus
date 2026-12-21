/** Tables in command output: `|`-separated and box-drawn, columns aligned with spaces under a header, CSV and TSV. */

export type TableFormat = 'pipe'|'aligned'|'csv'|'tsv'

export interface ParsedTable {
    format: TableFormat
    /** At most MAX_COLUMNS of them */
    columns: string[]
    rows: string[][]
    /** Columns the output has, when that is more */
    totalColumns: number
    /** Whether the first row was a real header (a generated one is "Column 1", ...) */
    hasHeader: boolean
    /** Line range (from 0, end exclusive) the table was found in */
    startLine: number
    endLine: number
}

/** Longest line looked at, and most rows parsed */
const MAX_LINE = 4096
export const MAX_TABLE_ROWS = 100000
/** Columns kept; the rest is counted only */
export const MAX_COLUMNS = 200

const CELL_SEPARATORS = '|│┃║'
const SEPARATOR_LINE = /^[\s\-+=|:─━═┌┐└┘├┤┬┴┼╭╮╯╰╞╡╪╒╕╘╛╔╗╚╝╠╣╦╩╬┃┏┓┗┛┣┫┳┻╋│║]+$/
const DASHES = /[-─═━]{2}/

function isSeparatorLine (line: string): boolean {
    return SEPARATOR_LINE.test(line) && DASHES.test(line)
}

function hasCellSeparator (line: string): boolean {
    for (const c of CELL_SEPARATORS) {
        if (line.includes(c)) {
            return true
        }
    }
    return false
}

function splitCells (line: string): string[] {
    let text = line.trim()
    const cells: string[] = []
    let current = ''
    for (const c of text) {
        if (CELL_SEPARATORS.includes(c)) {
            cells.push(current)
            current = ''
        } else {
            current += c
        }
    }
    cells.push(current)
    // A border at either end leaves an empty cell there
    if (text && CELL_SEPARATORS.includes(text[0])) {
        cells.shift()
    }
    text = text.trimEnd()
    if (text && CELL_SEPARATORS.includes(text[text.length - 1]) && cells.length) {
        cells.pop()
    }
    return cells.map(x => x.trim())
}

function generatedColumns (count: number): string[] {
    return Array.from({ length: count }, (_, i) => `Column ${i + 1}`)
}

/**
 * The longest run of `|`/box lines with the same number of cells and at least one separator line.
 * psql, mysql, Markdown tables and box-drawn tables all look like this.
 */
export function parsePipeTable (lines: string[]): ParsedTable|null {
    let best: ParsedTable|null = null
    let i = 0
    while (i < lines.length) {
        const line = lines[i].substring(0, MAX_LINE)
        if (!hasCellSeparator(line) && !isSeparatorLine(line)) {
            i++
            continue
        }
        const start = i
        const rows: string[][] = []
        let header: string[]|null = null
        let separators = 0
        let width = -1
        let previousWasData = false
        let firstDataIndex = -1
        while (i < lines.length && rows.length <= MAX_TABLE_ROWS) {
            const current = lines[i].substring(0, MAX_LINE)
            if (isSeparatorLine(current)) {
                separators++
                // A separator right under the first row makes it the header
                if (previousWasData && rows.length === 1 && !header && separators === 1 + (firstDataIndex > start ? 1 : 0)) {
                    header = rows.pop()!
                }
                previousWasData = false
                i++
                continue
            }
            if (!hasCellSeparator(current)) {
                break
            }
            const cells = splitCells(current)
            if (width === -1) {
                width = cells.length
                firstDataIndex = i
            } else if (cells.length !== width) {
                break
            }
            rows.push(cells)
            previousWasData = true
            i++
        }
        if (separators > 0 && width >= 2 && rows.length + (header ? 1 : 0) >= 2) {
            const table: ParsedTable = {
                format: 'pipe',
                columns: (header ?? generatedColumns(width)).slice(0, MAX_COLUMNS),
                rows: width > MAX_COLUMNS ? rows.map(x => x.slice(0, MAX_COLUMNS)) : rows,
                totalColumns: width,
                hasHeader: !!header,
                startLine: start,
                endLine: i,
            }
            if (!best || table.endLine - table.startLine > best.endLine - best.startLine) {
                best = table
            }
        }
        if (i === start) {
            i++
        }
    }
    return best
}

// Columns aligned with spaces

interface Span {
    start: number
    end: number
}

/**
 * Columns are runs of positions that hold a character in at least one row, separated by
 * positions that are blank in every row. Runs without header text belong to the column on
 * their left; so do runs whose cells are all empty. This handles right-aligned numbers and
 * values with spaces in them, as long as the header names each column.
 */
export function alignedColumns (header: string, rows: string[]): Span[] {
    const width = rows.reduce((max, x) => Math.max(max, x.length), header.length)
    const mark = (used: Uint8Array, line: string) => {
        for (let x = 0; x < line.length; x++) {
            if (line.charCodeAt(x) !== 32) {
                used[x] = 1
            }
        }
    }
    // Which positions the rows use is worked out once, not per column
    const inRows = new Uint8Array(width)
    for (const row of rows) {
        mark(inRows, row)
    }
    const emptyInRows = (span: Span) => !inRows.subarray(span.start, span.end).includes(1)
    const used = inRows.slice()
    mark(used, header)
    const runs: Span[] = []
    let x = 0
    while (x < width) {
        while (x < width && !used[x]) {
            x++
        }
        if (x >= width) {
            break
        }
        const start = x
        while (x < width && used[x]) {
            x++
        }
        runs.push({ start, end: x })
    }
    const columns: Span[] = []
    for (const run of runs) {
        const title = header.substring(run.start, run.end).trim()
        const empty = emptyInRows(run)
        if (columns.length && (!title || empty && title.length < 2)) {
            columns[columns.length - 1].end = run.end
        } else {
            columns.push({ ...run })
        }
    }
    // Header words that a single blank in every row split apart (`CONTAINER ID`) belong together
    const merged: Span[] = []
    for (const column of columns) {
        const previous = merged[merged.length - 1] as Span|undefined
        if (previous && column.start - previous.end === 1 && emptyInRows(column)) {
            previous.end = column.end
        } else {
            merged.push(column)
        }
    }
    return merged
}

function cutCells (line: string, columns: Span[]): string[] {
    return columns.slice(0, MAX_COLUMNS).map((column, i) => {
        const end = i === columns.length - 1 ? line.length : columns[i + 1].start
        return line.substring(i === 0 ? 0 : column.start, end).trim()
    })
}

const HEADER_WORD = /^[A-Za-z%#][\w%#/().:-]*$/

/**
 * Whether the first line reads like a header: words, no numbers, at least two of them capitalised
 * or all in capitals - `NAME READY STATUS`, `USER PID %CPU`, `Filesystem Size Used Avail`.
 */
export function looksLikeHeader (line: string): boolean {
    const words = line.trim().split(/\s+/)
    if (words.length < 2 || words.some(x => !HEADER_WORD.test(x))) {
        return false
    }
    const capitalised = words.filter(x => /^[A-Z%#]/.test(x)).length
    return capitalised >= 2 && capitalised >= words.length / 2
}

export interface AlignedOptions {
    /** A command hint said this is a table: the header and digit checks are skipped */
    trusted?: boolean
}

/** A table whose first non-blank line is the header and whose columns line up with spaces */
export function parseAlignedTable (lines: string[], options: AlignedOptions = {}): ParsedTable|null {
    let start = 0
    while (start < lines.length && !lines[start].trim()) {
        start++
    }
    let end = start + 1
    while (end < lines.length && lines[end].trim() && end - start <= MAX_TABLE_ROWS) {
        end++
    }
    const tabless = (x: string) => x.substring(0, MAX_LINE).replace(/\t/g, '    ').trimEnd()
    const header = tabless(lines[start] ?? '')
    const rows = lines.slice(start + 1, end).map(tabless)
    if (!header || rows.length < 1) {
        return null
    }
    if (!options.trusted) {
        if (rows.length < 2 || !looksLikeHeader(header) || hasCellSeparator(header)) {
            return null
        }
        // Real tables have numbers, sizes, ages or ids in most rows; a list of names does not
        const withDigits = rows.filter(x => /\d/.test(x)).length
        if (withDigits < rows.length * 0.6) {
            return null
        }
    }
    const columns = alignedColumns(header, rows)
    if (columns.length < 2) {
        return null
    }
    // Every header word must sit inside a column, not across two
    const headerCells = cutCells(header, columns)
    if (headerCells.some(x => !x)) {
        return null
    }
    return {
        format: 'aligned',
        columns: headerCells,
        totalColumns: columns.length,
        rows: rows.map(x => cutCells(x, columns)),
        hasHeader: true,
        startLine: start,
        endLine: end,
    }
}

// CSV and TSV

export function parseDelimited (text: string, delimiter: string): string[][] {
    const rows: string[][] = []
    let row: string[] = []
    let cell = ''
    let quoted = false
    let i = 0
    while (i < text.length && rows.length <= MAX_TABLE_ROWS) {
        const c = text[i]
        if (quoted) {
            if (c === '"') {
                if (text[i + 1] === '"') {
                    cell += '"'
                    i += 2
                    continue
                }
                quoted = false
            } else {
                cell += c
            }
            i++
            continue
        }
        if (c === '"' && !cell) {
            quoted = true
        } else if (c === delimiter) {
            row.push(cell)
            cell = ''
        } else if (c === '\n') {
            row.push(cell.replace(/\r$/, ''))
            rows.push(row)
            row = []
            cell = ''
        } else {
            cell += c
        }
        i++
    }
    if (cell || row.length) {
        row.push(cell.replace(/\r$/, ''))
        rows.push(row)
    }
    return rows.filter(x => x.length > 1 || x[0] !== '')
}

/** CSV or TSV with the same number of cells in (nearly) every row. `delimiter` null: tab, comma or semicolon, whichever fits. */
export function parseCsv (text: string, delimiter: string|null = null): ParsedTable|null {
    const firstLine = text.substring(0, Math.min(text.length, MAX_LINE)).split('\n', 1)[0]
    const candidates = delimiter ? [delimiter] : ['\t', ',', ';'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)
    for (const candidate of candidates) {
        if (!firstLine.includes(candidate)) {
            continue
        }
        const rows = parseDelimited(text, candidate)
        if (rows.length < 2) {
            continue
        }
        const width = rows[0].length
        const consistent = rows.filter(x => x.length === width).length
        if (width < 2 || consistent < rows.length * 0.9) {
            continue
        }
        const header = rows[0]
        return {
            format: candidate === '\t' ? 'tsv' : 'csv',
            columns: header.slice(0, MAX_COLUMNS).map((x, i) => x.trim() || `Column ${i + 1}`),
            rows: rows.slice(1).map(x => Array.from({ length: Math.min(width, MAX_COLUMNS) }, (_, i) => x[i] ?? '')),
            totalColumns: width,
            hasHeader: true,
            startLine: 0,
            endLine: rows.length,
        }
    }
    return null
}

/** What the file name says: `cat x.csv`, `cat x.tsv` */
export type Delimited = 'csv'|'tsv'

/**
 * A table from a file with delimiters. The terminal turns tabs into spaces up to the next tab stop,
 * so a TSV file on screen is read by its aligned columns - which works while the values fit their stops.
 */
export function parseDelimitedFile (text: string, kind: Delimited): ParsedTable|null {
    const aligned = () => parseAlignedTable(text.split('\n'), { trusted: true })
    return kind === 'tsv' ? parseCsv(text, '\t') ?? aligned() : parseCsv(text)
}

/** Any table the viewer can show: by the file's kind if known, `|`/box, aligned columns, then CSV/TSV */
export function parseAnyTable (text: string, delimited: Delimited|null = null): ParsedTable|null {
    const table = delimited && parseDelimitedFile(text, delimited)
    if (table) {
        return table
    }
    const lines = text.split('\n')
    return parsePipeTable(lines) ?? parseAlignedTable(lines, { trusted: true }) ?? parseCsv(text)
}

// Sorting and filtering

const UNITS: Record<string, number> = {
    '': 1, k: 1e3, m: 1e6, g: 1e9, t: 1e12, p: 1e15,
    ki: 1024, mi: 1024 ** 2, gi: 1024 ** 3, ti: 1024 ** 4, pi: 1024 ** 5,
}
const NUMBER = /^([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s?([kmgtp]i?)?b?%?$/i

/** kubectl's ages: `45s`, `10m`, `3h`, `5d`, `2d3h`, `1y` - lower case, so `12M` stays a size */
const DURATION = /^(?:(\d+)y)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/
const DURATION_UNITS = [365 * 86400, 86400, 3600, 60, 1]

/** The number in a cell - `42`, `-3.5`, `1,234`, `12%`, `3.5G`, `512Mi`, `10kB`, an age like `3h` - or null */
export function numericValue (cell: string): number|null {
    const text = cell.trim()
    if (!text || text.length > 32) {
        return null
    }
    const duration = DURATION.exec(text)
    if (duration && (duration.slice(1) as (string|undefined)[]).some(x => x !== undefined)) {
        return (duration.slice(1) as (string|undefined)[]).reduce((sum, x, i) => sum + (x ? Number(x) * DURATION_UNITS[i] : 0), 0)
    }
    const match = NUMBER.exec(text)
    if (!match) {
        return null
    }
    const value = Number(match[1].replace(/,/g, ''))
    const unit = UNITS[((match[2] as string|undefined) ?? '').toLowerCase()] as number|undefined
    return Number.isFinite(value) && unit ? value * unit : null
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Compares two cells: numbers by value, the rest as text with numbers in it in order; empty cells last */
export function compareCells (a: string, b: string): number {
    const emptyA = !a.trim()
    const emptyB = !b.trim()
    if (emptyA || emptyB) {
        return emptyA === emptyB ? 0 : emptyA ? 1 : -1
    }
    const x = numericValue(a)
    const y = numericValue(b)
    if (x !== null && y !== null) {
        return x - y
    }
    if (x !== null) {
        return -1
    }
    if (y !== null) {
        return 1
    }
    return collator.compare(a, b)
}

/** Rows sorted by one column; a stable sort, so equal rows keep their order */
export function sortRows (rows: string[][], column: number, descending: boolean): string[][] {
    const indexed = rows.map((row, index) => ({ row, index }))
    indexed.sort((a, b) => {
        const result = compareCells(a.row[column] ?? '', b.row[column] ?? '')
        if (result !== 0) {
            // Empty cells stay last both ways
            const aEmpty = !(a.row[column] ?? '').trim()
            const bEmpty = !(b.row[column] ?? '').trim()
            if (aEmpty !== bEmpty) {
                return result
            }
            return descending ? -result : result
        }
        return a.index - b.index
    })
    return indexed.map(x => x.row)
}

/** Rows with a cell that contains the filter text, ignoring case */
export function filterRows (rows: string[][], filter: string): string[][] {
    const needle = filter.trim().toLowerCase()
    if (!needle) {
        return rows
    }
    return rows.filter(row => row.some(cell => cell.toLowerCase().includes(needle)))
}
