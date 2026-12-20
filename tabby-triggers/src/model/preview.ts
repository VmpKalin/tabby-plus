// The "try it" box of the editor: what a pattern matches in sample text. Pure module.
import { capLine, matchLine } from './matcher'

export interface PreviewSegment {
    text: string
    hit: boolean
}

export interface PreviewLine {
    segments: PreviewSegment[]
    matched: boolean
}

export interface Preview {
    lines: PreviewLine[]
    /** Lines with at least one match */
    matchedLines: number
    matches: number
}

export const MAX_PREVIEW_LINES = 50

/**
 * Matches the sample exactly as terminal output would be matched: line by line, with the
 * same length and match-count limits.
 * @param regex must have the `g` flag and must have passed `checkRegex`
 */
export function buildPreview (regex: RegExp, sample: string, maxLineLength: number, maxMatches: number): Preview {
    const preview: Preview = { lines: [], matchedLines: 0, matches: 0 }
    for (const raw of sample.split(/\r?\n/).slice(0, MAX_PREVIEW_LINES)) {
        const text = capLine(raw, maxLineLength)
        const match = matchLine(regex, text, maxMatches)
        const segments: PreviewSegment[] = []
        let offset = 0
        for (const range of match?.ranges ?? []) {
            if (range.start > offset) {
                segments.push({ text: text.slice(offset, range.start), hit: false })
            }
            segments.push({ text: text.slice(range.start, range.end), hit: true })
            offset = range.end
        }
        if (offset < text.length || !segments.length) {
            segments.push({ text: text.slice(offset), hit: false })
        }
        preview.lines.push({ segments, matched: !!match })
        if (match) {
            preview.matchedLines++
            preview.matches += match.ranges.length
        }
    }
    return preview
}
