// From what is stored in the config to patterns ready to run. Pure module.
import { ActivePattern } from './matcher'
import { BUILTIN_PATTERNS } from './patterns'
import { RegexCheckError, compileUserRegex } from './regexCheck'

export interface CustomPattern {
    name: string
    regex: string
    ignoreCase?: boolean
    enabled?: boolean
}

export type QuickSelectAction = 'copy' | 'paste'

export const MAX_CUSTOM_PATTERNS = 50
const MAX_NAME_LENGTH = 60

/** Whatever the config file holds, as a list of well-formed entries (not yet checked as expressions) */
export function sanitizeCustomPatterns (value: unknown): CustomPattern[] {
    if (!Array.isArray(value)) {
        return []
    }
    const result: CustomPattern[] = []
    for (const item of value) {
        if (!item || typeof item !== 'object' || typeof item.regex !== 'string') {
            continue
        }
        const name = typeof item.name === 'string' ? item.name.trim().slice(0, MAX_NAME_LENGTH) : ''
        result.push({
            name: name || `Pattern ${result.length + 1}`,
            regex: item.regex,
            ignoreCase: item.ignoreCase === true,
            enabled: item.enabled !== false,
        })
        if (result.length >= MAX_CUSTOM_PATTERNS) {
            break
        }
    }
    return result
}

export interface PatternProblem {
    name: string
    message: string
}

/**
 * The patterns to run. A custom pattern that does not compile or does not pass the safety
 * check is left out and reported; it never runs.
 */
export function buildPatterns (switches: unknown, custom: unknown): { patterns: ActivePattern[], problems: PatternProblem[] } {
    const patterns: ActivePattern[] = []
    const problems: PatternProblem[] = []
    sanitizeCustomPatterns(custom).forEach((item, index) => {
        if (!item.enabled) {
            return
        }
        try {
            patterns.push({
                id: `custom:${index}`,
                name: item.name,
                regexes: [compileUserRegex(item.regex, item.ignoreCase)],
                // Of two matches of the same length the user's own pattern wins, the first listed first
                priority: index - MAX_CUSTOM_PATTERNS,
                custom: true,
            })
        } catch (error) {
            problems.push({ name: item.name, message: error instanceof RegexCheckError ? error.message : 'Not a valid regular expression' })
        }
    })
    const flags = switches && typeof switches === 'object' ? switches as Record<string, unknown> : {}
    for (const pattern of BUILTIN_PATTERNS) {
        const flag = flags[pattern.id]
        if (typeof flag === 'boolean' ? flag : pattern.enabledByDefault) {
            patterns.push({
                id: pattern.id, name: pattern.name, regexes: pattern.regexes, priority: pattern.priority, group: pattern.group, refine: pattern.refine,
            })
        }
    }
    return { patterns, problems }
}

export function sanitizeAction (value: unknown): QuickSelectAction {
    return value === 'paste' ? 'paste' : 'copy'
}
