// Search and ranking for the snippet picker. Pure module.
import { Snippet } from './model'
import { ScopeState, TerminalContext, scopeState } from './scope'

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ScopeMode = 'filter'|'rank'

export interface SnippetMatch {
    snippet: Snippet
    score: number
    scope: ScopeState
}

export interface SearchOptions {
    /**
     * `filter`: snippets scoped to another host/profile are hidden.
     * `rank`: they stay, below everything else.
     */
    scopeMode?: ScopeMode
}

const SCOPE_ORDER: Record<ScopeState, number> = { match: 0, global: 1, mismatch: 2 }
// In a text search scope nudges the order but a clearly better text match still wins
const SCOPE_BONUS: Record<ScopeState, number> = { match: 8, global: 0, mismatch: -8 }

/**
 * How well `term` matches `text`, 0 (not at all) to 100 (equal). Both must be lower-case.
 * `fuzzy` additionally accepts the letters in order with gaps ("dklg" -> "docker logs").
 */
export function matchQuality (term: string, text: string, fuzzy: boolean): number {
    if (!term || !text) {
        return 0
    }
    if (text === term) {
        return 100
    }
    const index = text.indexOf(term)
    if (index === 0) {
        return 90
    }
    if (index > 0) {
        return /[\p{L}\p{N}]/u.test(text[index - 1]) ? 60 : 75
    }
    if (!fuzzy || term.length < 2) {
        return 0
    }
    // Subsequence: reward letters that start a word or follow the previous hit directly
    let position = -1
    let bonus = 0
    for (const char of term) {
        const next = text.indexOf(char, position + 1)
        if (next === -1) {
            return 0
        }
        if (next === 0 || !/[\p{L}\p{N}]/u.test(text[next - 1]) || next === position + 1) {
            bonus++
        }
        position = next
    }
    return 10 + Math.round(30 * bonus / term.length)
}

function termScore (term: string, snippet: Snippet): number {
    // The command is long free text where letters-in-order matches nearly everything, so it and
    // the description only count on a real substring; names, tags and groups are short enough for fuzzy
    const fields: [string|undefined, number, boolean][] = [
        [snippet.name, 1, true],
        ...(snippet.tags ?? []).map((tag): [string, number, boolean] => [tag, 0.8, true]),
        [snippet.group, 0.6, true],
        [snippet.command, 0.5, false],
        [snippet.description, 0.4, false],
    ]
    let best = 0
    for (const [text, weight, fuzzy] of fields) {
        if (text) {
            best = Math.max(best, weight * matchQuality(term, text.toLowerCase(), fuzzy))
        }
    }
    return best
}

/**
 * Every whitespace-separated term has to match something (name, tag, group, command text
 * or description). Best match first; with an empty query: snippets scoped to this terminal,
 * then the rest in their stored order.
 */
export function searchSnippets (snippets: Snippet[], query: string, context: TerminalContext|null, options: SearchOptions = {}): SnippetMatch[] {
    const terms = query.toLowerCase().split(/\s+/).filter(x => x)
    const matches: (SnippetMatch & { index: number })[] = []

    snippets.forEach((snippet, index) => {
        const scope = scopeState(snippet, context)
        if (scope === 'mismatch' && (options.scopeMode ?? 'filter') === 'filter') {
            return
        }
        let score = 0
        for (const term of terms) {
            const s = termScore(term, snippet)
            if (!s) {
                return
            }
            score += s
        }
        if (terms.length) {
            score += SCOPE_BONUS[scope]
        }
        matches.push({ snippet, score, scope, index })
    })

    matches.sort((a, b) => b.score - a.score || SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope] || a.index - b.index)
    return matches.map(({ snippet, score, scope }) => ({ snippet, score, scope }))
}
