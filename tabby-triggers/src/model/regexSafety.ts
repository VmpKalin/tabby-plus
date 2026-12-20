// A conservative static check of a user-written regular expression. Pure module.
//
// JavaScript's regex engine backtracks and cannot be interrupted, and the text a trigger runs
// on is whatever a remote machine printed. A pattern such as `(a+)+$` takes time exponential in
// the line length, so one crafted line would freeze the window. Those shapes are refused here,
// before the pattern ever runs. What is refused is anything that *may* be ambiguous under
// repetition; some harmless patterns are refused with it, which is the price of a simple check.
import { MAX_REGEX_LENGTH } from './trigger'

export interface RegexIssue {
    severity: 'error'|'warning'
    code: 'empty'|'too-long'|'syntax'|'matches-empty'|'nested-quantifier'|'empty-repetition'|'ambiguous-alternation'|'unanalysable'|'too-many-repetitions'|'overlapping-repetitions'|'backreference'
    message: string
}

export interface RegexCheck {
    /** No errors: the pattern may run. Warnings do not count. */
    ok: boolean
    issues: RegexIssue[]
    /**
     * Set when the pattern may only look at the start of each line: its worst case grows
     * with a power of the line length, so the length is what keeps it fast.
     */
    lineLimit?: number
}

interface Node {
    kind: 'seq'|'alt'|'group'|'atom'
    children: Node[]
    min: number
    max: number
    /** Atoms only: the text of the token */
    source: string
    /** Anchors, word boundaries and lookarounds: match without consuming */
    zeroWidth: boolean
    backreference: boolean
}

/** A pattern with a backreference looks at no more of a line than this */
export const BACKREFERENCE_LINE_LIMIT = 250

/** A group repeated at least this many times is treated as a loop */
const LOOP_MIN_REPEATS = 3

class ParseError extends Error { }

function node (kind: Node['kind'], children: Node[] = [], source = ''): Node {
    return { kind, children, min: 1, max: 1, source, zeroWidth: false, backreference: false }
}

/**
 * Parses the structure only: groups, alternatives, quantifiers, and atoms as opaque tokens.
 * Runs after the engine accepted the pattern, so it does not have to diagnose syntax.
 */
class Parser {
    private pos = 0
    private depth = 0

    constructor (private source: string) { }

    parse (): Node {
        const result = this.parseAlternatives()
        if (this.pos < this.source.length) {
            throw new ParseError()
        }
        return result
    }

    private parseAlternatives (): Node {
        const alternatives = [this.parseSequence()]
        while (this.source[this.pos] === '|') {
            this.pos++
            alternatives.push(this.parseSequence())
        }
        return alternatives.length === 1 ? alternatives[0] : node('alt', alternatives)
    }

    private parseSequence (): Node {
        const items: Node[] = []
        while (this.pos < this.source.length && this.source[this.pos] !== '|' && this.source[this.pos] !== ')') {
            const item = this.parseAtom()
            this.parseQuantifier(item)
            items.push(item)
        }
        return node('seq', items)
    }

    private parseAtom (): Node {
        const start = this.pos
        const char = this.source[this.pos]
        if (char === '(') {
            return this.parseGroup()
        }
        if (char === '[') {
            this.pos++
            while (this.pos < this.source.length && this.source[this.pos] !== ']') {
                this.pos += this.source[this.pos] === '\\' ? 2 : 1
            }
            if (this.pos >= this.source.length) {
                throw new ParseError()
            }
            this.pos++
            return node('atom', [], this.source.slice(start, this.pos))
        }
        if (char === '\\') {
            const next = this.source[this.pos + 1] ?? ''
            this.pos += 2
            if (next === 'k' && this.source[this.pos] === '<') {
                const end = this.source.indexOf('>', this.pos)
                if (end !== -1) {
                    this.pos = end + 1
                }
            }
            const result = node('atom', [], this.source.slice(start, this.pos))
            result.zeroWidth = next === 'b' || next === 'B'
            result.backreference = /[1-9k]/.test(next) && (next !== 'k' || result.source.length > 2)
            return result
        }
        // Astral characters are one atom even though they are two code units
        const length = String.fromCodePoint(this.source.codePointAt(this.pos)!).length
        this.pos += length
        const result = node('atom', [], this.source.slice(start, this.pos))
        result.zeroWidth = char === '^' || char === '$'
        return result
    }

    private parseGroup (): Node {
        if (++this.depth > 50) {
            throw new ParseError()
        }
        this.pos++
        let zeroWidth = false
        if (this.source[this.pos] === '?') {
            const rest = this.source.slice(this.pos)
            const prefix = /^\?(?:<[=!]|[=!]|<[^>]*>|[a-z-]*:)/.exec(rest)
            if (!prefix) {
                throw new ParseError()
            }
            zeroWidth = /^\?<?[=!]/.test(prefix[0])
            this.pos += prefix[0].length
        }
        const body = this.parseAlternatives()
        if (this.source[this.pos] !== ')') {
            throw new ParseError()
        }
        this.pos++
        this.depth--
        const result = node('group', [body])
        result.zeroWidth = zeroWidth
        return result
    }

    private parseQuantifier (target: Node): void {
        const rest = this.source.slice(this.pos, this.pos + 24)
        const match = /^(?:[*+?]|\{(\d+)(,(\d*))?\})/.exec(rest)
        if (!match) {
            return
        }
        this.pos += match[0].length
        if (match[0] === '*') {
            target.min = 0
            target.max = Infinity
        } else if (match[0] === '+') {
            target.max = Infinity
        } else if (match[0] === '?') {
            target.min = 0
        } else {
            const [, min, range, max] = match as (string|undefined)[]
            target.min = parseInt(min ?? '1', 10)
            target.max = range === undefined ? target.min : max ? parseInt(max, 10) : Infinity
        }
        if (this.source[this.pos] === '?') {
            // Lazy: the same amount of backtracking, in the other order
            this.pos++
        }
    }
}

function isVariable (x: Node): boolean {
    return x.min !== x.max
}

function canBeEmpty (x: Node): boolean {
    if (x.min === 0 || x.zeroWidth || x.backreference) {
        return true
    }
    switch (x.kind) {
        case 'atom':
            return false
        case 'alt':
            return x.children.some(canBeEmpty)
        default:
            return x.children.every(canBeEmpty)
    }
}

function walk (x: Node, visit: (x: Node) => void): void {
    visit(x)
    for (const child of x.children) {
        walk(child, visit)
    }
}

function containsVariableQuantifier (x: Node): boolean {
    return x.children.some(child => isVariable(child) || containsVariableQuantifier(child))
}

// Whether two single-character atoms can match the same character is decided by trying them on
// a sample: all of printable ASCII, the usual whitespace, and a few characters from beyond.
const SAMPLE = [
    9, 10, 13, 0xa0, 0xe9, 0x3b1, 0x436, 0x4e2d, 0x2028, 0xfeff, 0x1f600,
    ...Array.from({ length: 95 }, (_, i) => 32 + i),
].map(x => String.fromCodePoint(x))

function charSet (atom: Node, flags: string): Set<string>|null {
    if (atom.kind !== 'atom' || atom.zeroWidth || atom.backreference) {
        return null
    }
    try {
        const regex = new RegExp(`^(?:${atom.source})$`, flags)
        return new Set(SAMPLE.filter(x => regex.test(x)))
    } catch {
        return null
    }
}

function overlap (a: Set<string>, b: Set<string>): boolean {
    for (const x of a) {
        if (b.has(x)) {
            return true
        }
    }
    return false
}

function unwrap (x: Node): Node {
    while ((x.kind === 'seq' || x.kind === 'group' && !x.zeroWidth) && x.children.length === 1 && x.min === 1 && x.max === 1) {
        x = x.children[0]
    }
    return x
}

/**
 * A repeated body with repetition inside is still unambiguous when it is a plain run of
 * single-character atoms, every repeated one of which shares no character with any other,
 * and it begins or ends with a required atom that shares no character with the rest: that
 * atom then marks where each round starts. `(\w+\.)+` and `(,\s*\d+)*` pass; `(\w+\.?)+` and
 * `(\d+\.\d+,)+` do not.
 */
function isDelimited (body: Node, flags: string): boolean {
    const inner = unwrap(body)
    const items = (inner.kind === 'seq' ? inner.children : [inner]).filter(x => !(x.kind === 'atom' && x.zeroWidth))
    if (!items.length) {
        return false
    }
    const sets: Set<string>[] = []
    for (const item of items) {
        const set = charSet(item, flags)
        if (!set) {
            return false
        }
        sets.push(set)
    }
    const disjointFromRest = (index: number): boolean => sets.every((x, i) => i === index || !overlap(x, sets[index]))
    for (let i = 0; i < items.length; i++) {
        if (isVariable(items[i]) && !disjointFromRest(i)) {
            return false
        }
    }
    // A marker that itself repeats only marks anything when something else is required too
    const marks = (index: number): boolean => items[index].min >= 1 && disjointFromRest(index) &&
        (!isVariable(items[index]) || items.some((x, i) => i !== index && x.min >= 1))
    return marks(0) || marks(items.length - 1)
}

/** The literal text of an alternative made of plain characters only, else null */
function literalText (alternative: Node, flags: string): string|null {
    const inner = unwrap(alternative)
    const items = inner.kind === 'seq' ? inner.children : [inner]
    let text = ''
    for (const item of items) {
        if (item.kind !== 'atom' || item.zeroWidth || item.backreference || item.min !== 1 || item.max !== 1) {
            return null
        }
        if (/^[^\\.[\]]$/u.test(item.source)) {
            text += item.source
        } else if (/^\\[^\w\s]$/.test(item.source)) {
            text += item.source[1]
        } else {
            return null
        }
    }
    return flags.includes('i') ? text.toLowerCase() : text
}

/**
 * Alternatives inside a loop are fine when it is always clear which one is meant: plain words
 * none of which starts another, or alternatives that begin with different characters.
 */
function isDeterministicChoice (alt: Node, flags: string): boolean {
    const texts = alt.children.map(x => literalText(x, flags))
    if (texts.every((x): x is string => x !== null)) {
        return texts.every((a, i) => !!a && texts.every((b, j) => i === j || !b.startsWith(a)))
    }
    const firsts: Set<string>[] = []
    for (const alternative of alt.children) {
        const inner = unwrap(alternative)
        const first = (inner.kind === 'seq' ? inner.children : [inner]).find(x => !(x.kind === 'atom' && x.zeroWidth))
        const set = first && first.min >= 1 ? charSet(first, flags) : null
        if (!set) {
            return false
        }
        firsts.push(set)
    }
    return firsts.every((a, i) => firsts.every((b, j) => i >= j || !overlap(a, b)))
}

function union (lists: Set<string>[][]): Set<string>[] {
    return [...new Set(lists.flat())]
}

/** The most repetitions in `open` that can all match one and the same character */
function overlapDepth (open: Set<string>[]): number {
    let depth = 0
    for (const char of SAMPLE) {
        depth = Math.max(depth, open.filter(x => x.has(char)).length)
    }
    return depth
}

function allChars (x: Node, flags: string): Set<string> {
    const result = new Set<string>()
    walk(x, y => {
        if (y.kind === 'atom' && !y.zeroWidth) {
            for (const char of charSet(y, flags) ?? SAMPLE) {
                result.add(char)
            }
        }
    })
    return result
}

/**
 * Only one alternative is taken, so what they leave open is not added up: the first thing
 * each one left open becomes one entry that matches what any of them could, and so on.
 */
function mergeAlternatives (before: Set<string>[], results: Set<string>[][]): Set<string>[] {
    const survivors = before.filter(x => results.some(y => y.includes(x)))
    const added = results.map(x => x.filter(y => !before.includes(y)))
    const merged: Set<string>[] = []
    for (let i = 0; i < Math.max(...added.map(x => x.length)); i++) {
        merged.push(new Set(added.flatMap(x => [...x[i] ?? []])))
    }
    return [...survivors, ...merged]
}

/**
 * Follows the pattern left to right, keeping the repetitions of variable length that a later
 * one could still fight with over the same characters. A required character none of them can
 * match settles the matter and closes them: `\d+\.\d+` never has more than one open, `.*a.*`
 * has two. A group repeated a fixed number of times is walked twice. The count is the exponent
 * of the worst case, give or take: overestimated, never under.
 *
 * @returns what is still open after `x`
 */
function measure (x: Node, open: Set<string>[], flags: string, state: { degree: number }): Set<string>[] {
    const opened = (list: Set<string>[], set: Set<string>): Set<string>[] => {
        const result = [...list, set]
        state.degree = Math.max(state.degree, overlapDepth(result))
        return result
    }
    if (x.kind === 'atom') {
        if (x.zeroWidth) {
            return open
        }
        const set = charSet(x, flags) ?? new Set(SAMPLE)
        const result = x.min >= 1 ? open.filter(y => overlap(y, set)) : open
        return isVariable(x) ? opened(result, set) : result
    }
    if (x.kind === 'alt') {
        return mergeAlternatives(open, x.children.map(y => measure(y, open, flags, state)))
    }
    if (x.kind === 'seq') {
        return x.children.reduce((result, child) => measure(child, result, flags, state), open)
    }
    if (x.zeroWidth) {
        // A lookaround consumes nothing, so what it leaves open is gone when it is done
        measure(x.children[0], open, flags, state)
        return open
    }
    let result = measure(x.children[0], open, flags, state)
    if (x.max >= 2) {
        const again = measure(x.children[0], result, flags, state)
        result = x.min >= 2 ? again : union([result, again])
    }
    if (isVariable(x) && result.every(y => open.includes(y))) {
        // Nothing inside is left open, but the group as a whole comes a varying number of times
        result = opened(result, allChars(x, flags))
    }
    return x.min === 0 ? union([open, result]) : result
}

/** How much of a line a pattern with this many competing repetitions may look at */
export function lineLimitForDegree (degree: number): number|undefined {
    return degree <= 1 ? undefined : degree === 2 ? 250 : 100
}

function analyse (root: Node, flags: string): RegexIssue[] {
    const issues = new Map<string, RegexIssue>()
    const add = (issue: RegexIssue): void => {
        if (!issues.has(issue.code)) {
            issues.set(issue.code, issue)
        }
    }

    walk(root, x => {
        if (x.backreference) {
            add({ severity: 'warning', code: 'backreference', message: `Backreferences can make matching slow on long lines. Only the first ${BACKREFERENCE_LINE_LIMIT} characters of each line are examined for this trigger.` })
        }
        if (x.kind !== 'group' || x.max < LOOP_MIN_REPEATS) {
            return
        }
        const body = x.children[0]
        if (canBeEmpty(body)) {
            add({
                severity: 'error',
                code: 'empty-repetition',
                message: 'A repeated group can match nothing at all. Make what is inside the group required.',
            })
            return
        }
        if (containsVariableQuantifier(x)) {
            if (!isDelimited(body, flags)) {
                add({
                    severity: 'error',
                    code: 'nested-quantifier',
                    message: 'A repeated group contains another repetition, as in (a+)+. One crafted line of output could freeze the window. Repeat only one of the two, or end the group with a separator that nothing else in it can match, as in (\\w+\\.)+',
                })
            }
            return
        }
        walk(body, y => {
            if (y.kind === 'alt' && !isDeterministicChoice(y, flags)) {
                add({
                    severity: 'error',
                    code: 'ambiguous-alternation',
                    message: 'A repeated group has alternatives that can start the same way, as in (a|ab)+. One crafted line of output could freeze the window.',
                })
            }
        })
    })
    return [...issues.values()]
}

/** @returns the engine's complaint when it does not compile; compiling runs nothing */
function tryCompile (source: string, flags: string): RegExp|string {
    try {
        return new RegExp(source, flags)
    } catch (error) {
        return error instanceof Error ? error.message : 'Not a valid regular expression.'
    }
}

function tryParse (source: string): Node|null {
    try {
        return new Parser(source).parse()
    } catch {
        return null
    }
}

export function regexFlags (caseInsensitive: boolean): string {
    return caseInsensitive ? 'gi' : 'g'
}

/**
 * Decides whether a pattern may run against terminal output.
 * The same check guards saving, importing and compiling at start-up.
 */
export function checkRegex (source: string, caseInsensitive = false): RegexCheck {
    const fail = (code: RegexIssue['code'], message: string): RegexCheck => ({ ok: false, issues: [{ severity: 'error', code, message }] })
    if (typeof source !== 'string' || !source) {
        return fail('empty', 'The regular expression is empty.')
    }
    if (source.length > MAX_REGEX_LENGTH) {
        return fail('too-long', `The regular expression is longer than ${MAX_REGEX_LENGTH} characters.`)
    }
    const flags = caseInsensitive ? 'i' : ''
    const compiled = tryCompile(source, flags)
    if (typeof compiled === 'string') {
        return fail('syntax', compiled)
    }
    const regex = compiled
    const root = tryParse(source)
    if (!root) {
        return fail('unanalysable', 'This regular expression could not be checked for safety. Try a simpler one.')
    }
    const issues = analyse(root, flags)
    if (issues.some(x => x.severity === 'error')) {
        return { ok: false, issues }
    }
    const state = { degree: 0 }
    measure(root, [], flags, state)
    if (state.degree >= 4) {
        return fail('too-many-repetitions', 'Four or more open-ended repetitions such as .* can match the same text. One long line of output could freeze the window. Use fewer, or put something required between them that they cannot match.')
    }
    let lineLimit = lineLimitForDegree(state.degree)
    if (issues.some(x => x.code === 'backreference')) {
        // What a backreference has to match is only known while matching, so the count above
        // says little about it: `(a*)\1\1\1b` is slow with a single repetition
        lineLimit = Math.min(lineLimit ?? BACKREFERENCE_LINE_LIMIT, BACKREFERENCE_LINE_LIMIT)
    }
    if (state.degree >= 2 && lineLimit) {
        issues.push({
            severity: 'warning',
            code: 'overlapping-repetitions',
            message: `Several open-ended repetitions such as .* can match the same text, which gets slow on long lines. Only the first ${lineLimit} characters of each line are examined for this trigger.`,
        })
    }

    // Only now is it safe to run it at all
    if (regex.test('') || regex.exec('a b')?.[0] === '') {
        issues.unshift({
            severity: 'error',
            code: 'matches-empty',
            message: 'The regular expression matches empty text, so it would match every line.',
        })
    }
    return { ok: !issues.some(x => x.severity === 'error'), issues, lineLimit }
}
