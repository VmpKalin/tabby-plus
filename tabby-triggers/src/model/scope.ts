// Which terminals a trigger applies to. Pure module.
import { TriggerScope } from './trigger'

/** What is known about a terminal pane; all of it comes from the profile, none from the output */
export interface PaneContext {
    profileId?: string
    profileName?: string
    /** The profile's group and that group's parents */
    groupIds?: string[]
    host?: string
}

function globToRegExp (glob: string): RegExp {
    const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    return new RegExp(`^${body}$`, 'i')
}

/**
 * A comma-separated list of patterns with `*` and `?`, case-insensitive, `!pattern` to exclude.
 * Each is tried on the profile name and on the host. Only exclusions means "everything else".
 */
export function globMatches (pattern: string, context: PaneContext): boolean {
    const subjects = [context.profileName, context.host].map(x => x?.trim()).filter((x): x is string => !!x)
    if (!subjects.length) {
        return false
    }
    const patterns = pattern.split(',').map(x => x.trim()).filter(x => x && x !== '!')
    const test = (glob: string): boolean => {
        const regex = globToRegExp(glob)
        return subjects.some(x => regex.test(x))
    }
    const negative = patterns.filter(x => x.startsWith('!')).map(x => x.slice(1).trim()).filter(x => x)
    const positive = patterns.filter(x => !x.startsWith('!'))
    if (negative.some(test)) {
        return false
    }
    return positive.length ? positive.some(test) : negative.length > 0
}

/** A scope that names nothing (no profiles ticked, empty pattern) matches nothing */
export function scopeMatches (scope: TriggerScope, context: PaneContext): boolean {
    switch (scope.type) {
        case 'all':
            return true
        case 'profiles':
            return !!context.profileId && scope.profileIds.includes(context.profileId)
        case 'group':
            return !!scope.group && (context.groupIds ?? []).includes(scope.group)
        case 'glob':
            return globMatches(scope.glob, context)
        default:
            return false
    }
}

/** A profile's group followed by its parent groups; survives a loop in hand-edited config */
export function groupChain (groupId: unknown, groups: unknown): string[] {
    const parents = new Map<string, string>()
    if (Array.isArray(groups)) {
        for (const group of groups) {
            if (group && typeof group.id === 'string' && typeof group.parentGroupId === 'string') {
                parents.set(group.id, group.parentGroupId)
            }
        }
    }
    const chain: string[] = []
    let current = typeof groupId === 'string' ? groupId : ''
    while (current && !chain.includes(current) && chain.length < 32) {
        chain.push(current)
        current = parents.get(current) ?? ''
    }
    return chain
}
