// Running triggers over one finished line of text, within fixed limits. Pure module.
import { checkRegex, regexFlags } from './regexSafety'
import { Trigger } from './trigger'

export interface CompiledTrigger {
    trigger: Trigger
    regex: RegExp
    /** A tighter limit than the global one, for patterns the safety check asked it for */
    lineLimit?: number
}

export interface MatchRange {
    /** Offsets into the line, in UTF-16 code units, end exclusive */
    start: number
    end: number
}

export interface LineMatch {
    ranges: MatchRange[]
    /** Text of the first match */
    first: string
}

/** @returns null for a trigger that is switched off or whose pattern must not run */
export function compileTrigger (trigger: Trigger): CompiledTrigger|null {
    if (!trigger.enabled) {
        return null
    }
    const check = checkRegex(trigger.regex, trigger.caseInsensitive)
    if (!check.ok) {
        return null
    }
    return {
        trigger,
        regex: new RegExp(trigger.regex, regexFlags(trigger.caseInsensitive)),
        lineLimit: check.lineLimit,
    }
}

/**
 * @param regex must have the `g` flag
 * @param text one line; the caller caps its length
 * @param maxMatches further matches on the line are not looked for
 */
export function matchLine (regex: RegExp, text: string, maxMatches: number): LineMatch|null {
    const ranges: MatchRange[] = []
    let first = ''
    regex.lastIndex = 0
    while (ranges.length < maxMatches) {
        const match = regex.exec(text)
        if (!match) {
            break
        }
        if (match[0] === '') {
            // Zero-width: nothing to paint, and the engine would not move on by itself
            regex.lastIndex++
            continue
        }
        if (!ranges.length) {
            first = match[0]
        }
        ranges.push({ start: match.index, end: match.index + match[0].length })
    }
    regex.lastIndex = 0
    return ranges.length ? { ranges, first } : null
}

export function capLine (text: string, maxLength: number): string {
    return text.length > maxLength ? text.slice(0, maxLength) : text
}

/**
 * Notices triggers that cost too much. A regex cannot be stopped half-way, so all that can
 * be done is to not run it again: after `strikes` slow lines, or a single very slow one.
 */
export class SlowTriggerTracker {
    private strikes = new Map<string, number>()

    constructor (
        private slowMs: number,
        private maxStrikes: number,
        private hardMs = slowMs * 10,
    ) { }

    /** @returns true when the trigger should now be switched off */
    record (id: string, elapsedMs: number): boolean {
        if (elapsedMs >= this.hardMs) {
            return true
        }
        if (elapsedMs < this.slowMs) {
            return false
        }
        const strikes = (this.strikes.get(id) ?? 0) + 1
        this.strikes.set(id, strikes)
        return strikes >= this.maxStrikes
    }

    reset (id: string): void {
        this.strikes.delete(id)
    }
}

export interface RowSegment {
    /** Index into the rows the line is made of */
    row: number
    start: number
    end: number
}

/**
 * A line wrapped over several rows is matched as one string; this cuts a match back up.
 * @param rowLengths string length each row contributed to the line
 */
export function splitRangeByRows (rowLengths: number[], range: MatchRange): RowSegment[] {
    const segments: RowSegment[] = []
    let offset = 0
    for (let row = 0; row < rowLengths.length && offset < range.end; row++) {
        const start = Math.max(range.start, offset) - offset
        const end = Math.min(range.end, offset + rowLengths[row]) - offset
        if (end > start) {
            segments.push({ row, start, end })
        }
        offset += rowLengths[row]
    }
    return segments
}

/**
 * Turns string offsets within one row into terminal columns. A wide character is one piece
 * of text over two cells, and a cell can hold several code units (combining marks, emoji).
 * @param cellLengths for each column, how many UTF-16 units it contributed: 0 for the second
 * half of a wide character
 * @returns first column and width in cells, or null when the range covers no cell
 */
export function columnsForRange (cellLengths: number[], start: number, end: number): { x: number, width: number }|null {
    let offset = 0
    let first = -1
    let last = -1
    for (let column = 0; column < cellLengths.length; column++) {
        const length = cellLengths[column]
        if (length === 0) {
            // Belongs to the wide character before it
            if (last === column - 1 && first !== -1) {
                last = column
            }
            continue
        }
        if (offset >= end) {
            break
        }
        if (offset + length > start) {
            if (first === -1) {
                first = column
            }
            last = column
        }
        offset += length
    }
    return first === -1 ? null : { x: first, width: last - first + 1 }
}
