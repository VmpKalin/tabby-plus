/** JSON in command output: checking, parsing (also JSON lines) and the rows of a collapsible tree. */

export interface JsonScan {
    /** Everything up to the end is valid JSON or the start of it */
    valid: boolean
    /** One whole value followed by nothing but whitespace */
    complete: boolean
    /** Where the first error is, as an offset into the text */
    errorAt: number
}

const enum Expect {
    Value = 0,
    ValueOrEnd = 1,
    Key = 2,
    KeyOrEnd = 3,
    Colon = 4,
    CommaOrEnd = 5,
    Nothing = 6,
}

function isSpace (c: number): boolean {
    return c === 32 || c === 9 || c === 10 || c === 13
}

function isDigit (c: number): boolean {
    return c >= 48 && c <= 57
}

/** Where a token ends (`end`), that the text stopped inside it (`partial`), or where it is wrong (`errorAt`) */
interface TokenScan {
    end: number
    partial: boolean
    errorAt: number
}

const tokenEnd = (end: number): TokenScan => ({ end, partial: false, errorAt: -1 })
const tokenPartial: TokenScan = { end: -1, partial: true, errorAt: -1 }
const tokenError = (at: number): TokenScan => ({ end: -1, partial: false, errorAt: at })

const HEX = /[0-9a-fA-F]/

/** An escape whose backslash is at `i` */
function scanEscape (text: string, i: number): TokenScan {
    if (i + 1 >= text.length) {
        return tokenPartial
    }
    if (text[i + 1] !== 'u') {
        return '"\\/bfnrt'.includes(text[i + 1]) ? tokenEnd(i + 2) : tokenError(i + 1)
    }
    for (let k = i + 2; k < i + 6; k++) {
        if (k >= text.length) {
            return tokenPartial
        }
        if (!HEX.test(text[k])) {
            return tokenError(k)
        }
    }
    return tokenEnd(i + 6)
}

/** A string whose opening quote is at `i` */
function scanString (text: string, start: number): TokenScan {
    let i = start + 1
    while (i < text.length) {
        const c = text.charCodeAt(i)
        if (c === 34) {
            return tokenEnd(i + 1)
        }
        if (c < 32) {
            return tokenError(i)
        }
        if (c === 92) {
            const escape = scanEscape(text, i)
            if (escape.end === -1) {
                return escape
            }
            i = escape.end
        } else {
            i++
        }
    }
    return tokenPartial
}

/** At least one digit from `i` on */
function scanDigits (text: string, start: number): TokenScan {
    let i = start
    while (i < text.length && isDigit(text.charCodeAt(i))) {
        i++
    }
    if (i === start) {
        return i >= text.length ? tokenPartial : tokenError(i)
    }
    return tokenEnd(i)
}

/** A number that starts at `i`: no leading zeros, digits after `.` and `e` */
function scanNumber (text: string, start: number): TokenScan {
    let i = text[start] === '-' ? start + 1 : start
    // A 0 stands alone: `01` is read as 0 followed by something that doesn't belong there
    const integer = text[i] === '0' ? tokenEnd(i + 1) : scanDigits(text, i)
    if (integer.end === -1) {
        return integer
    }
    i = integer.end
    if (text[i] === '.') {
        const fraction = scanDigits(text, i + 1)
        if (fraction.end === -1) {
            return fraction
        }
        i = fraction.end
    }
    if (text[i] === 'e' || text[i] === 'E') {
        const signed = text[i + 1] === '+' || text[i + 1] === '-' ? i + 2 : i + 1
        return scanDigits(text, signed)
    }
    return tokenEnd(i)
}

function scanLiteral (text: string, start: number): TokenScan {
    for (const word of ['true', 'false', 'null']) {
        const part = text.substring(start, start + word.length)
        if (part === word) {
            return tokenEnd(start + word.length)
        }
        if (part && word.startsWith(part)) {
            return tokenPartial
        }
    }
    return tokenError(start)
}

const VALID_PREFIX: JsonScan = { valid: true, complete: false, errorAt: -1 }

/**
 * Checks JSON without building it, in one linear pass. A text that stops in the middle of a value
 * is `valid` but not `complete` - that is what the first 64 KB of a large document look like.
 */
export function scanJson (text: string): JsonScan {
    const stack: string[] = []
    const inObject = () => stack[stack.length - 1] === '{'
    const afterValue = () => stack.length ? Expect.CommaOrEnd : Expect.Nothing
    let expect: Expect = Expect.Value
    let i = 0
    while (i < text.length) {
        const c = text[i]
        if (isSpace(text.charCodeAt(i))) {
            i++
            continue
        }
        const closes = c === '}' && (expect === Expect.KeyOrEnd || expect === Expect.CommaOrEnd && inObject()) ||
            c === ']' && (expect === Expect.ValueOrEnd || expect === Expect.CommaOrEnd && !inObject())
        if (closes) {
            stack.pop()
            expect = afterValue()
            i++
            continue
        }
        if (expect === Expect.CommaOrEnd && c === ',') {
            expect = inObject() ? Expect.Key : Expect.Value
            i++
            continue
        }
        if (expect === Expect.Colon && c === ':') {
            expect = Expect.Value
            i++
            continue
        }
        const key = expect === Expect.Key || expect === Expect.KeyOrEnd
        const value = expect === Expect.Value || expect === Expect.ValueOrEnd
        if (!value && !(key && c === '"')) {
            return { valid: false, complete: false, errorAt: i }
        }
        if (c === '{' || c === '[') {
            stack.push(c)
            expect = c === '{' ? Expect.KeyOrEnd : Expect.ValueOrEnd
            i++
            continue
        }
        const token = c === '"' ? scanString(text, i)
            : c === '-' || isDigit(text.charCodeAt(i)) ? scanNumber(text, i)
                : scanLiteral(text, i)
        if (token.partial) {
            return VALID_PREFIX
        }
        if (token.end === -1) {
            return { valid: false, complete: false, errorAt: token.errorAt }
        }
        i = token.end
        expect = key ? Expect.Colon : afterValue()
    }
    return expect === Expect.Nothing ? { valid: true, complete: true, errorAt: -1 } : VALID_PREFIX
}

/** Starts like a JSON object or array: the first character that is not a space */
export function startsLikeJson (text: string): boolean {
    const first = /\S/.exec(text.substring(0, 4096))
    return !!first && (first[0] === '{' || first[0] === '[')
}

export interface JsonLineValue {
    /** Line number, from 1 */
    line: number
    value: unknown
}

export type JsonDocument =
    | { kind: 'single', value: unknown }
    | { kind: 'lines', values: JsonLineValue[] }
    | { kind: 'error', message: string, offset: number, line: number, column: number }

/** Line and column (both from 1) of an offset */
export function lineAndColumn (text: string, offset: number): { line: number, column: number } {
    let line = 1
    let lineStart = 0
    const end = Math.min(offset, text.length)
    for (let i = 0; i < end; i++) {
        if (text.charCodeAt(i) === 10) {
            line++
            lineStart = i + 1
        }
    }
    return { line, column: end - lineStart + 1 }
}

function isContainer (value: unknown): boolean {
    return typeof value === 'object' && value !== null
}

/**
 * Lines that each hold one JSON object or array (`jq -c`, structured logs). At least two such
 * lines, and nothing else but blank lines. Returns null otherwise.
 */
export function parseJsonLines (text: string, minLines = 2): JsonLineValue[]|null {
    const values: JsonLineValue[] = []
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim()
        if (!line) {
            continue
        }
        if (!line.startsWith('{') && !line.startsWith('[')) {
            return null
        }
        try {
            const value = JSON.parse(line)
            if (!isContainer(value)) {
                return null
            }
            values.push({ line: i + 1, value })
        } catch {
            return null
        }
    }
    return values.length >= minLines ? values : null
}

/** One document, JSON lines, or where the text stops being JSON */
export function parseJsonDocument (text: string): JsonDocument {
    try {
        return { kind: 'single', value: JSON.parse(text) }
    } catch (error) {
        const lines = parseJsonLines(text)
        if (lines) {
            return { kind: 'lines', values: lines }
        }
        const scan = scanJson(text)
        const offset = scan.valid ? text.length : scan.errorAt
        return {
            kind: 'error',
            message: scan.valid ? 'The JSON ends too early' : 'Unexpected character',
            offset,
            ...lineAndColumn(text, offset),
        }
    }
}

// The tree

export type JsonKind = 'object'|'array'|'string'|'number'|'boolean'|'null'

export interface JsonRow {
    /** Index of the document (JSON lines have one per line) */
    root: number
    /** Path in JavaScript notation, `$` for the document itself */
    path: string
    /** Unique id of the node: root and path */
    id: string
    depth: number
    /** Property name or array index; null for a document */
    key: string|null
    kind: JsonKind
    /** Value text for leaves, a summary for containers */
    text: string
    expandable: boolean
    expanded: boolean
    /** A "show more" row standing for children not shown yet */
    more?: number
}

export interface JsonTreeOptions {
    expanded: Set<string>
    sortKeys: boolean
    /** Children shown per container, by node id; others get CHILDREN_PAGE */
    shownChildren?: Map<string, number>
    /** Stops adding rows after this many */
    maxRows?: number
}

export const CHILDREN_PAGE = 500
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

export function kindOf (value: unknown): JsonKind {
    if (value === null) {
        return 'null'
    }
    if (Array.isArray(value)) {
        return 'array'
    }
    switch (typeof value) {
        case 'object': return 'object'
        case 'string': return 'string'
        case 'number': return 'number'
        case 'boolean': return 'boolean'
        default: return 'null'
    }
}

export function childPath (parent: string, key: string|number): string {
    if (typeof key === 'number') {
        return `${parent}[${key}]`
    }
    return IDENTIFIER.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`
}

export function nodeId (root: number, path: string): string {
    return `${root}|${path}`
}

function entries (value: unknown, sortKeys: boolean): [string|number, unknown][] {
    if (Array.isArray(value)) {
        return value.map((x, i) => [i, x])
    }
    const keys = Object.keys(value as object)
    if (sortKeys) {
        keys.sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
    }
    return keys.map(k => [k, (value as Record<string, unknown>)[k]])
}

function size (value: unknown): number {
    return Array.isArray(value) ? value.length : Object.keys(value as object).length
}

function summary (value: unknown): string {
    if (Array.isArray(value)) {
        return value.length === 1 ? '[1 item]' : `[${value.length} items]`
    }
    const count = Object.keys(value as object).length
    return count === 1 ? '{1 key}' : `{${count} keys}`
}

/** What a leaf shows: strings quoted the JSON way, so control characters stay visible as escapes */
export function leafText (value: unknown): string {
    if (typeof value === 'string') {
        return JSON.stringify(value)
    }
    return String(value)
}

/**
 * The rows that are visible with the given nodes expanded, top to bottom. Works without
 * recursion so a deeply nested document cannot overflow the stack.
 */
export function jsonRows (roots: unknown[], options: JsonTreeOptions): JsonRow[] {
    const rows: JsonRow[] = []
    const maxRows = options.maxRows ?? Infinity
    interface Item { root: number, path: string, depth: number, key: string|null, value: unknown, more?: number, parentId?: string }
    const stack: Item[] = []
    for (let r = roots.length - 1; r >= 0; r--) {
        stack.push({ root: r, path: '$', depth: 0, key: null, value: roots[r] })
    }
    while (stack.length && rows.length < maxRows) {
        const item = stack.pop()!
        if (item.more !== undefined) {
            rows.push({
                root: item.root, path: item.path, id: `${item.parentId}|more`, depth: item.depth, key: null,
                kind: 'null', text: `${item.more} more`, expandable: false, expanded: false, more: item.more,
            })
            continue
        }
        const kind = kindOf(item.value)
        const id = nodeId(item.root, item.path)
        const container = kind === 'object' || kind === 'array'
        const expanded = container && options.expanded.has(id)
        rows.push({
            root: item.root,
            path: item.path,
            id,
            depth: item.depth,
            key: item.key,
            kind,
            text: container ? summary(item.value) : leafText(item.value),
            expandable: container && size(item.value) > 0,
            expanded,
        })
        if (!expanded) {
            continue
        }
        const children = entries(item.value, options.sortKeys)
        const shown = Math.min(children.length, options.shownChildren?.get(id) ?? CHILDREN_PAGE)
        if (shown < children.length) {
            stack.push({ root: item.root, path: item.path, depth: item.depth + 1, key: null, value: null, more: children.length - shown, parentId: id })
        }
        for (let i = shown - 1; i >= 0; i--) {
            const [key, value] = children[i]
            stack.push({
                root: item.root,
                path: childPath(item.path, key),
                depth: item.depth + 1,
                key: String(key),
                value,
            })
        }
    }
    return rows
}

/** Total length of the ids kept: in a very deep document every id holds the whole path down to it */
const MAX_ID_CHARS = 20000000

/** Ids of every container, for "expand all"; stops at `limit` */
export function allContainerIds (roots: unknown[], limit = 20000): Set<string> {
    const ids = new Set<string>()
    const stack: { root: number, path: string, value: unknown }[] = roots.map((value, root) => ({ root, path: '$', value }))
    let characters = 0
    while (stack.length && ids.size < limit && characters < MAX_ID_CHARS) {
        const item = stack.pop()!
        if (typeof item.value !== 'object' || item.value === null) {
            continue
        }
        ids.add(nodeId(item.root, item.path))
        characters += item.path.length
        for (const [key, value] of entries(item.value, false)) {
            if (typeof value === 'object' && value !== null) {
                stack.push({ root: item.root, path: childPath(item.path, key), value })
            }
        }
    }
    return ids
}

/** Ids of the containers down to `depth` levels, for the first view */
export function idsToDepth (roots: unknown[], depth: number): Set<string> {
    const ids = new Set<string>()
    const walk = (root: number, path: string, value: unknown, level: number) => {
        if (level >= depth || typeof value !== 'object' || value === null) {
            return
        }
        ids.add(nodeId(root, path))
        const children = entries(value, false)
        for (const [key, child] of children.slice(0, CHILDREN_PAGE)) {
            walk(root, childPath(path, key), child, level + 1)
        }
    }
    roots.forEach((value, root) => walk(root, '$', value, 0))
    return ids
}

/** The value at a path made by `childPath` */
export function valueAt (root: unknown, path: string): unknown {
    let value = root
    const steps = /\.([A-Za-z_$][\w$]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/g
    let match = null as RegExpExecArray|null
    let consumed = 1
    if (!path.startsWith('$')) {
        return undefined
    }
    while ((match = steps.exec(path)) !== null) {
        if (match.index !== consumed) {
            return undefined
        }
        consumed = match.index + match[0].length
        if (typeof value !== 'object' || value === null) {
            return undefined
        }
        const groups = match as (string|undefined)[]
        const key = groups[1] ?? (groups[2] !== undefined ? Number(groups[2]) : JSON.parse(groups[3] ?? '""'))
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
            return undefined
        }
        value = (value as Record<string, unknown>)[key]
    }
    return consumed === path.length ? value : undefined
}

/** Text for "copy value": JSON for containers, strings as they are; null when it is nested too deeply for JSON.stringify */
export function copyText (value: unknown): string|null {
    if (typeof value === 'string') {
        return value
    }
    try {
        // JSON.parse copes with any depth, stringify recurses and overflows the stack
        return (JSON.stringify(value, null, 2) as string|undefined) ?? String(value)
    } catch {
        return null
    }
}
