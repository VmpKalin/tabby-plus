/*
 * Search and ranking for the switcher. Pure: no Angular or tabby imports, so it can be unit
 * tested and reused by other sources.
 */

/** The part of a `SwitcherItem` that ranking looks at */
export interface RankableItem {
    id: string
    type: string
    title: string
    host?: string
    cwd?: string
    detail?: string
    keywords?: string[]
    lastActivity?: number
    isOpen?: boolean
    favorite?: boolean
}

export interface RankedItem<T> {
    item: T
    score: number
}

export interface ParsedQuery {
    /** Item types to keep, or null for all */
    types: string[]|null
    /** Lowercased search words; every one has to match */
    tokens: string[]
}

export interface RankOptions {
    /** Return at most this many results */
    limit?: number
    /** With an empty query this item (normally the focused tab) goes after the other open ones */
    currentId?: string
}

/** `t:` style prefixes that narrow the list to some item types */
export const TYPE_PREFIXES: Record<string, string[]> = {
    t: ['tab', 'pane'],
    h: ['host'],
    f: ['folder'],
    x: ['tmux'],
    w: ['workspace'],
    p: ['parked'],
}

const FIELD_WEIGHT = {
    title: 1,
    host: 0.8,
    cwd: 0.6,
    detail: 0.4,
    keywords: 0.4,
}

const SUBSTRING_BASE = 100
const PREFIX_BONUS = 60
const WORD_START_BONUS = 40
const WORD_END_BONUS = 15
const EXACT_BONUS = 40
/** A scattered (subsequence) match never outranks a contiguous one in the same field */
const SUBSEQUENCE_MAX = 90

const FAVORITE_BOOST = 30
const OPEN_BOOST = 15

/** Substring matches further into a long text are not checked: the first few decide the score */
const MAX_OCCURRENCES = 8

interface PreparedField {
    text: string
    lower: string
}

interface Prepared {
    title: PreparedField
    host: PreparedField|null
    cwd: PreparedField|null
    detail: PreparedField|null
    keywords: PreparedField[]
}

// Items live for as long as the switcher is open and are ranked again on every keystroke
const preparedCache = new WeakMap<object, Prepared>()

function field (text: string|undefined): PreparedField|null {
    return text ? { text, lower: text.toLowerCase() } : null
}

function prepare (item: RankableItem): Prepared {
    let prepared = preparedCache.get(item)
    if (!prepared) {
        prepared = {
            title: { text: item.title, lower: item.title.toLowerCase() },
            host: field(item.host),
            cwd: field(item.cwd),
            detail: field(item.detail),
            keywords: (item.keywords ?? []).map(field).filter((x): x is PreparedField => !!x),
        }
        preparedCache.set(item, prepared)
    }
    return prepared
}

export function parseQuery (query: string): ParsedQuery {
    let text = query.trim()
    let types: string[]|null = null
    const prefix = /^([a-z]):\s*/i.exec(text)
    if (prefix && prefix[1].toLowerCase() in TYPE_PREFIXES) {
        types = TYPE_PREFIXES[prefix[1].toLowerCase()]
        text = text.substring(prefix[0].length)
    }
    return {
        types,
        tokens: text.toLowerCase().split(/\s+/).filter(x => x),
    }
}

function isAlphanumeric (code: number): boolean {
    return code >= 48 && code <= 57 || code >= 97 && code <= 122 || code >= 65 && code <= 90 || code > 127
}

function isUpper (code: number): boolean {
    return code >= 65 && code <= 90
}

function isLower (code: number): boolean {
    return code >= 97 && code <= 122
}

/** Start of the text, first character after a separator, or a camelCase hump */
function isWordStart (text: string, index: number): boolean {
    if (index === 0) {
        return true
    }
    const previous = text.charCodeAt(index - 1)
    if (!isAlphanumeric(previous)) {
        return true
    }
    return isUpper(text.charCodeAt(index)) && isLower(previous)
}

function isWordEnd (text: string, index: number): boolean {
    return index >= text.length || !isAlphanumeric(text.charCodeAt(index))
}

function substringScore (token: string, f: PreparedField): number {
    let best = 0
    let index = f.lower.indexOf(token)
    for (let n = 0; index !== -1 && n < MAX_OCCURRENCES; n++) {
        let score = SUBSTRING_BASE
        if (index === 0) {
            score += PREFIX_BONUS
        } else if (isWordStart(f.text, index)) {
            score += WORD_START_BONUS
        }
        if (isWordEnd(f.text, index + token.length)) {
            score += WORD_END_BONUS
        }
        if (score > best) {
            best = score
        }
        index = f.lower.indexOf(token, index + 1)
    }
    if (!best) {
        return 0
    }
    if (f.lower.length === token.length) {
        best += EXACT_BONUS
    }
    // Among equal matches the shorter text is the closer one
    return best - Math.min(10, (f.lower.length - token.length) / 8)
}

function subsequenceScore (token: string, f: PreparedField): number {
    const text = f.lower
    const n = token.length
    if (n < 2 || n > text.length) {
        return 0
    }

    // Forward: the earliest place where the whole token has been seen
    let ti = 0
    let end = -1
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === token.charCodeAt(ti)) {
            ti++
            if (ti === n) {
                end = i
                break
            }
        }
    }
    if (end === -1) {
        return 0
    }

    // Backward from there: the tightest window that ends at that place
    const positions = new Array<number>(n)
    ti = n - 1
    for (let i = end; i >= 0 && ti >= 0; i--) {
        if (text.charCodeAt(i) === token.charCodeAt(ti)) {
            positions[ti] = i
            ti--
        }
    }

    let score = 0
    let wordStarts = 0
    for (let k = 0; k < n; k++) {
        score += 6
        if (isWordStart(f.text, positions[k])) {
            score += 8
            wordStarts++
        }
        if (k > 0 && positions[k] === positions[k - 1] + 1) {
            score += 5
        }
    }
    const span = end - positions[0] + 1
    // Letters scattered over a long path or sentence are noise, not a match - unless they
    // are initials ("wf3" for web-frontend-3)
    if (span > n * 3 + 4 && wordStarts < n) {
        return 0
    }
    score -= Math.min(20, span - n)
    // 19 = the most one character can earn above
    return Math.max(1, Math.min(SUBSEQUENCE_MAX, SUBSEQUENCE_MAX * score / (19 * n)))
}

function fuzzyFieldScore (token: string, f: PreparedField|null): number {
    if (!f) {
        return 0
    }
    return substringScore(token, f) || subsequenceScore(token, f)
}

/**
 * How well one search word matches one item, or 0. Title, host and cwd are matched fuzzily;
 * detail and keywords (notes, tags…) only as substrings, because a few letters in order can
 * be found in almost any sentence.
 */
function tokenScore (token: string, p: Prepared): number {
    let best = FIELD_WEIGHT.title * fuzzyFieldScore(token, p.title)
    best = Math.max(best, FIELD_WEIGHT.host * fuzzyFieldScore(token, p.host))
    best = Math.max(best, FIELD_WEIGHT.cwd * fuzzyFieldScore(token, p.cwd))
    if (p.detail) {
        best = Math.max(best, FIELD_WEIGHT.detail * substringScore(token, p.detail))
    }
    for (const keyword of p.keywords) {
        best = Math.max(best, FIELD_WEIGHT.keywords * substringScore(token, keyword))
    }
    return best
}

/** Score of an item for already parsed search words; 0 when some word does not match */
export function scoreItem (item: RankableItem, tokens: string[]): number {
    if (!tokens.length) {
        return 0
    }
    const prepared = prepare(item)
    let total = 0
    for (const token of tokens) {
        const score = tokenScore(token, prepared)
        if (!score) {
            return 0
        }
        total += score
    }
    let score = total / tokens.length
    if (item.favorite) {
        score += FAVORITE_BOOST
    }
    if (item.isOpen) {
        score += OPEN_BOOST
    }
    return score
}

function compareRecency (a: RankableItem, b: RankableItem): number {
    return (b.lastActivity ?? 0) - (a.lastActivity ?? 0)
}

function compareTitle (a: RankableItem, b: RankableItem): number {
    const x = a.title.toLowerCase()
    const y = b.title.toLowerCase()
    return x < y ? -1 : x > y ? 1 : 0
}

/** Favourites, then what is open, then what was used recently, then everything else */
function emptyQueryGroup (item: RankableItem, currentId?: string): number {
    if (item.favorite) {
        return 0
    }
    if (item.isOpen) {
        return item.id === currentId ? 2 : 1
    }
    return item.lastActivity ? 3 : 4
}

/**
 * Filters and orders items for a query.
 *
 * Every word of the query has to match, each in any field. Better matches first; favourites
 * and open items get a head start; equal scores are ordered by last activity. With an empty
 * query: favourites, open items by last activity, recently used ones, then the rest by title.
 */
export function rankItems<T extends RankableItem> (items: readonly T[], query: string, options: RankOptions = {}): RankedItem<T>[] {
    const { types, tokens } = parseQuery(query)
    const candidates = types ? items.filter(x => types.includes(x.type)) : items
    const result: RankedItem<T>[] = []

    if (!tokens.length) {
        const groups = new Map<T, number>()
        for (const item of candidates) {
            groups.set(item, emptyQueryGroup(item, options.currentId))
        }
        for (const item of candidates) {
            result.push({ item, score: 0 })
        }
        result.sort((a, b) =>
            groups.get(a.item)! - groups.get(b.item)! ||
            compareRecency(a.item, b.item) ||
            compareTitle(a.item, b.item))
    } else {
        for (const item of candidates) {
            const score = Math.round(scoreItem(item, tokens))
            if (score > 0) {
                result.push({ item, score })
            }
        }
        result.sort((a, b) =>
            b.score - a.score ||
            compareRecency(a.item, b.item) ||
            compareTitle(a.item, b.item))
    }

    return options.limit !== undefined ? result.slice(0, options.limit) : result
}

/** "now", "3m ago", "2h ago", "5d ago", "3w ago", "2y ago"; empty without a timestamp */
export function formatRelativeTime (timestamp: number|undefined, now: number): string {
    if (!timestamp) {
        return ''
    }
    const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
    if (seconds < 60) {
        return 'now'
    }
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) {
        return `${minutes}m ago`
    }
    const hours = Math.floor(minutes / 60)
    if (hours < 24) {
        return `${hours}h ago`
    }
    const days = Math.floor(hours / 24)
    if (days < 14) {
        return `${days}d ago`
    }
    if (days < 365) {
        return `${Math.floor(days / 7)}w ago`
    }
    return `${Math.floor(days / 365)}y ago`
}
