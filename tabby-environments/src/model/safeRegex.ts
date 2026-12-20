// User-written regular expressions, bounded. Pure module.
//
// JavaScript cannot interrupt a regular expression that is running, so the work is bounded
// in three ways: the pattern is short and is refused when it has the shape that backtracks
// exponentially, the text it runs against is short, and a pattern that still turns out slow
// is switched off after its first slow run (see PatternSet in patterns.ts).

/** Longest pattern accepted */
export const MAX_PATTERN_LENGTH = 300
/** Longest text a pattern is ever run against */
export const MAX_SUBJECT_LENGTH = 2000
/** A repeat count above this is treated like `*` */
const SMALL_REPEAT = 10

export interface CompiledPattern {
    source: string
    regex: RegExp
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type CompileResult = { ok: true, pattern: CompiledPattern } | { ok: false, source: string, error: string }

interface Quantifier {
    length: number
    unbounded: boolean
}

function readQuantifier (source: string, at: number): Quantifier|null {
    const c = source[at]
    if (c === '*' || c === '+') {
        return { length: 1, unbounded: true }
    }
    if (c === '?') {
        return { length: 1, unbounded: false }
    }
    if (c === '{') {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at, at + 24))
        if (!m) {
            return null
        }
        // {n} repeats n times, {n,} without bound, {n,m} up to m
        const max = !m[2] ? Number(m[1]) : m[3] ? Number(m[3]) : Infinity
        return { length: m[0].length, unbounded: max > SMALL_REPEAT }
    }
    return null
}

/**
 * Finds the shape behind exponential backtracking: a group that is repeated without a small
 * bound and whose body itself repeats without bound or offers alternatives, as in `(a+)+`,
 * `(\w*)*` or `(a|ab)*`. It errs on the side of refusing: `(foo|bar)+` is harmless and
 * refused all the same, as telling the two apart needs more than a scan.
 * Returns a description of the problem, or null.
 */
export function findCatastrophicShape (source: string): string|null {
    // One entry per open group: does its body, at any depth, repeat without bound or contain `|`?
    const stack: { risky: boolean }[] = [{ risky: false }]
    let i = 0
    while (i < source.length) {
        const c = source[i]
        if (c === '\\') {
            i += 2
            continue
        }
        if (c === '[') {
            // Character class: nothing in it repeats
            i++
            if (source[i] === '^') {
                i++
            }
            if (source[i] === ']') {
                i++
            }
            while (i < source.length && source[i] !== ']') {
                i += source[i] === '\\' ? 2 : 1
            }
            i++
            continue
        }
        if (c === '(') {
            stack.push({ risky: false })
            i++
            continue
        }
        if (c === '|') {
            stack[stack.length - 1].risky = true
            i++
            continue
        }
        if (c === ')') {
            const group = stack.length > 1 ? stack.pop()! : { risky: false }
            const q = readQuantifier(source, i + 1)
            if (q?.unbounded && group.risky) {
                return 'a repeated group must not itself contain a repeat (* + {n,}) or alternatives (|)'
            }
            // What is inside a group is inside every group around it
            if (group.risky || q?.unbounded) {
                stack[stack.length - 1].risky = true
            }
            i += 1 + (q?.length ?? 0)
            continue
        }
        const q = readQuantifier(source, i)
        if (q) {
            if (q.unbounded) {
                stack[stack.length - 1].risky = true
            }
            i += q.length
            continue
        }
        i++
    }
    return null
}

/** Compiles one user-written pattern, case-insensitively, or says why it is refused */
export function compilePattern (source: string): CompileResult {
    if (source.length > MAX_PATTERN_LENGTH) {
        return { ok: false, source, error: `longer than ${MAX_PATTERN_LENGTH} characters` }
    }
    if (/\\[1-9]|\\k</.test(source)) {
        return { ok: false, source, error: 'back-references are not supported' }
    }
    const shape = findCatastrophicShape(source)
    if (shape) {
        return { ok: false, source, error: shape }
    }
    try {
        return { ok: true, pattern: { source, regex: new RegExp(source, 'i') } }
    } catch (error) {
        return { ok: false, source, error: error instanceof Error ? error.message.replace(/^Invalid regular expression: /, '') : 'not a regular expression' }
    }
}

/** The part of `text` patterns may see: its end, as that is where the command is */
export function boundSubject (text: string): string {
    return text.length > MAX_SUBJECT_LENGTH ? text.slice(text.length - MAX_SUBJECT_LENGTH) : text
}
