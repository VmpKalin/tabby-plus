// Runs the patterns over the screen and settles which match gets each cell. Pure module.
import { LogicalLine, Segment, segmentsOf } from './screen'
import { PatternDef } from './patterns'

/** A pattern ready to run: a built-in one, or a user's expression that passed the checks */
export interface ActivePattern {
    id: string
    name: string
    regexes: RegExp[]
    priority: number
    group?: number
    /** A user's pattern: tighter limits, and the first capture group is the text when it took part in the match */
    custom?: boolean
    refine?: PatternDef['refine']
}

export interface Match {
    patternId: string
    text: string
    /** Index of the logical line and the range in its text */
    line: number
    start: number
    end: number
    priority: number
    /** The visible cells, top to bottom */
    segments: Segment[]
}

export interface MatchLimits {
    /** Built-in patterns read at most this much of a (joined) line */
    maxLineLength: number
    /** Custom patterns read less: the static check allows expressions that are quadratic in the line length */
    maxCustomLineLength: number
    /** Matches kept per pattern in one viewport */
    maxMatchesPerPattern: number
    /** Matches kept in all */
    maxMatches: number
    /** The whole scan stops after this long */
    budgetMs: number
    /** A custom pattern is stopped and reported after this long */
    customBudgetMs: number
}

export const DEFAULT_LIMITS: MatchLimits = {
    maxLineLength: 8192,
    maxCustomLineLength: 2000,
    maxMatchesPerPattern: 500,
    maxMatches: 2000,
    budgetMs: 150,
    customBudgetMs: 40,
}

export interface ScanResult {
    matches: Match[]
    /** Names of custom patterns that ran out of time */
    slow: string[]
    /** Not everything was scanned: out of time or too many matches */
    partial: boolean
}

interface IndexedMatch extends RegExpExecArray {
    indices?: ([number, number]|undefined)[]
}

function pickRange (match: IndexedMatch, pattern: ActivePattern): [number, number]|null {
    let start = match.index
    let end = start + match[0].length
    const group = pattern.group ?? (pattern.custom && match[1] ? 1 : 0)
    if (group) {
        const indices = match.indices?.[group]
        if (!indices || indices[1] <= indices[0]) {
            return null
        }
        [start, end] = indices
    }
    if (pattern.refine) {
        const kept = pattern.refine(match.input.slice(start, end))
        if (!kept || kept[1] <= kept[0]) {
            return null
        }
        end = start + kept[1]
        start += kept[0]
    }
    return [start, end]
}

/**
 * Where matches overlap, the longest stays; of equal ones the pattern with the lower priority
 * number, then the one further left. The result does not depend on the order of the input.
 */
export function resolveOverlaps (candidates: readonly Match[]): Match[] {
    const ordered = [...candidates].sort((a, b) =>
        a.line - b.line ||
        b.end - b.start - (a.end - a.start) ||
        a.priority - b.priority ||
        a.start - b.start ||
        (a.patternId < b.patternId ? -1 : a.patternId > b.patternId ? 1 : 0))
    const kept: Match[] = []
    let line = -1
    let taken: Match[] = []
    for (const candidate of ordered) {
        if (candidate.line !== line) {
            line = candidate.line
            taken = []
        }
        if (taken.every(x => candidate.end <= x.start || candidate.start >= x.end)) {
            taken.push(candidate)
            kept.push(candidate)
        }
    }
    return kept
}

/** Bottom row first, left to right within a row: the newest output gets the shortest labels */
export function sortForLabels (matches: readonly Match[]): Match[] {
    const anchor = (match: Match) => match.segments[match.segments.length - 1]
    return [...matches].sort((a, b) =>
        anchor(b).row - anchor(a).row ||
        a.segments[0].row - b.segments[0].row ||
        a.segments[0].startCol - b.segments[0].startCol)
}

/**
 * Lines are read bottom-up, so when a limit cuts the scan short it is the oldest output that
 * goes without labels.
 */
export function scan (
    lines: readonly LogicalLine[],
    patterns: readonly ActivePattern[],
    visibleRows: number,
    limits: MatchLimits = DEFAULT_LIMITS,
    now: () => number = Date.now,
): ScanResult {
    const started = now()
    const candidates: Match[] = []
    const slow: string[] = []
    let partial = false

    for (const pattern of patterns) {
        const patternStarted = now()
        let found = 0
        let stopped = false
        for (let index = lines.length - 1; index >= 0 && !stopped; index--) {
            const line = lines[index]
            const text = line.text.slice(0, pattern.custom ? limits.maxCustomLineLength : limits.maxLineLength)
            if (!text.trim()) {
                continue
            }
            for (const regex of pattern.regexes) {
                const time = now()
                if (time - started > limits.budgetMs) {
                    partial = stopped = true
                } else if (pattern.custom && time - patternStarted > limits.customBudgetMs) {
                    slow.push(pattern.name)
                    partial = stopped = true
                }
                if (stopped) {
                    break
                }
                regex.lastIndex = 0
                let match: IndexedMatch|null = null
                while ((match = regex.exec(text))) {
                    if (!match[0]) {
                        // An empty match would never move on
                        regex.lastIndex++
                        continue
                    }
                    const range = pickRange(match, pattern)
                    if (!range) {
                        continue
                    }
                    const [start, end] = range
                    const segments = segmentsOf(line, start, end, visibleRows)
                    if (!segments.length) {
                        continue
                    }
                    candidates.push({
                        patternId: pattern.id, text: text.slice(start, end), line: index, start, end, priority: pattern.priority, segments,
                    })
                    if (++found >= limits.maxMatchesPerPattern) {
                        partial = stopped = true
                        break
                    }
                }
            }
        }
        if (now() - started > limits.budgetMs) {
            partial = true
            break
        }
    }

    let matches = resolveOverlaps(candidates)
    if (matches.length > limits.maxMatches) {
        partial = true
        matches = sortForLabels(matches).slice(0, limits.maxMatches)
    }
    return { matches, slow, partial }
}
