// Per-host / per-profile scoping of snippets. Pure module.
import { Snippet } from './model'

/** What is known about the terminal a snippet would go to */
export interface TerminalContext {
    profileId?: string
    host?: string
    user?: string
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ScopeState = 'global'|'match'|'mismatch'

function globToRegExp (glob: string): RegExp {
    const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    return new RegExp(`^${body}$`, 'i')
}

/**
 * ssh_config-like host patterns: a list separated by commas or spaces, `*` and `?` wildcards,
 * `!pattern` to exclude, case-insensitive. A pattern containing `@` is matched against
 * `user@host`, any other against the host alone.
 * A list of exclusions only (`!*.prod.example.com`) matches every other host.
 */
export function hostPatternMatches (pattern: string, context: TerminalContext): boolean {
    const host = context.host?.trim()
    if (!host) {
        return false
    }
    const patterns = pattern.split(/[\s,]+/).filter(x => x && x !== '!')
    const test = (glob: string): boolean => {
        if (glob.includes('@')) {
            return !!context.user && globToRegExp(glob).test(`${context.user}@${host}`)
        }
        return globToRegExp(glob).test(host)
    }
    const negative = patterns.filter(x => x.startsWith('!')).map(x => x.slice(1))
    const positive = patterns.filter(x => !x.startsWith('!'))
    if (negative.some(test)) {
        return false
    }
    return positive.length ? positive.some(test) : negative.length > 0
}

export function isScoped (snippet: Snippet): boolean {
    return !!snippet.scope?.profileIds?.length || !!snippet.scope?.hostPattern?.trim()
}

/**
 * A scoped snippet matches when the terminal's profile is one of its profiles OR the host
 * matches its pattern: "this profile, and also anything in *.staging" is the useful reading,
 * while AND would make the profile list pointless whenever a pattern is given.
 */
export function scopeState (snippet: Snippet, context: TerminalContext|null): ScopeState {
    if (!isScoped(snippet)) {
        return 'global'
    }
    if (!context) {
        return 'mismatch'
    }
    if (context.profileId && snippet.scope!.profileIds?.includes(context.profileId)) {
        return 'match'
    }
    const pattern = snippet.scope!.hostPattern?.trim()
    if (pattern && hostPatternMatches(pattern, context)) {
        return 'match'
    }
    return 'mismatch'
}
