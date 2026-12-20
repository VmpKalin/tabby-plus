// Environments and the rules that assign a terminal to one. Pure module.
import { compilePattern } from './safeRegex'

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ConfirmMode = 'off'|'dangerous'|'always'
// eslint-disable-next-line @typescript-eslint/no-type-alias
export type RuleField = 'profile'|'group'|'name'|'host'

export const CONFIRM_MODES: ConfirmMode[] = ['off', 'dangerous', 'always']
export const RULE_FIELDS: RuleField[] = ['profile', 'group', 'name', 'host']

export interface Environment {
    id: string
    name: string
    /** Short text of the badge, e.g. PROD */
    label: string
    /** #rgb or #rrggbb */
    color: string
    confirm: ConfirmMode
}

export interface EnvironmentRule {
    /** Environment id */
    environment: string
    field: RuleField
    /**
     * `profile`: a profile id. Otherwise a glob (`*`, `?`, whole value, case-insensitive)
     * or, written as /…/, a regular expression (case-insensitive, found anywhere)
     */
    value: string
}

/** What is known about the profile a terminal was opened from */
export interface ProfileFacts {
    id?: string
    name?: string
    host?: string
    /** Names of the profile's group and of the groups around it */
    groups?: string[]
}

export const MAX_ENVIRONMENTS = 50
export const MAX_RULES = 500
const MAX_NAME_LENGTH = 40
const MAX_LABEL_LENGTH = 10
const MAX_VALUE_LENGTH = 300
const FALLBACK_COLOR = '#8b8d98'

export const DEFAULT_ENVIRONMENTS: Environment[] = [
    { id: 'production', name: 'Production', label: 'PROD', color: '#e5484d', confirm: 'dangerous' },
    { id: 'staging', name: 'Staging', label: 'STAGE', color: '#f5a524', confirm: 'off' },
    { id: 'development', name: 'Development', label: 'DEV', color: '#30a46c', confirm: 'off' },
]

/** Offered by a button in the settings; nothing is assigned until the user adds rules */
export const SUGGESTED_RULES: EnvironmentRule[] = [
    { environment: 'production', field: 'group', value: '*prod*' },
    { environment: 'production', field: 'name', value: '*prod*' },
    { environment: 'production', field: 'host', value: '*prod*' },
    { environment: 'staging', field: 'group', value: '*stag*' },
    { environment: 'staging', field: 'name', value: '*stag*' },
    { environment: 'staging', field: 'host', value: '*stag*' },
    { environment: 'development', field: 'group', value: '*dev*' },
    { environment: 'development', field: 'name', value: '*dev*' },
    { environment: 'development', field: 'host', value: '*dev*' },
]

const text = (value: unknown, max: number): string => typeof value === 'string' ? value.trim().slice(0, max) : ''

/** The colour ends up in CSS, so nothing but a hex colour gets through */
export function sanitizeColor (value: unknown): string {
    const color = text(value, 16).toLowerCase()
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(color) ? color : FALLBACK_COLOR
}

/** The badge text for an environment that has none: the start of its name */
export function defaultLabel (name: string): string {
    return name.replace(/\s+/g, '').slice(0, 5).toUpperCase()
}

export function sanitizeEnvironments (raw: unknown): Environment[] {
    if (!Array.isArray(raw)) {
        return []
    }
    const result: Environment[] = []
    const seen = new Set<string>()
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            continue
        }
        const id = text(item.id, 64)
        const name = text(item.name, MAX_NAME_LENGTH)
        if (!id || !name || seen.has(id)) {
            continue
        }
        seen.add(id)
        result.push({
            id,
            name,
            label: text(item.label, MAX_LABEL_LENGTH) || defaultLabel(name),
            color: sanitizeColor(item.color),
            confirm: CONFIRM_MODES.includes(item.confirm) ? item.confirm : 'off',
        })
        if (result.length >= MAX_ENVIRONMENTS) {
            break
        }
    }
    return result
}

/** Rules for environments that no longer exist are kept out */
export function sanitizeRules (raw: unknown, environments: Environment[]): EnvironmentRule[] {
    if (!Array.isArray(raw)) {
        return []
    }
    const ids = new Set(environments.map(x => x.id))
    const result: EnvironmentRule[] = []
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            continue
        }
        const environment = text(item.environment, 64)
        const value = text(item.value, MAX_VALUE_LENGTH)
        if (!ids.has(environment) || !RULE_FIELDS.includes(item.field) || !value) {
            continue
        }
        result.push({ environment, field: item.field, value })
        if (result.length >= MAX_RULES) {
            break
        }
    }
    return result
}

/** An id for a new environment that is not taken yet */
export function newEnvironmentId (name: string, environments: Environment[]): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'environment'
    const taken = new Set(environments.map(x => x.id))
    let id = base
    for (let n = 2; taken.has(id); n++) {
        id = `${base}-${n}`
    }
    return id
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ValueMatcher = (candidate: string) => boolean

const REGEX_VALUE = /^\/(.+)\/i?$/

/** Why a rule's value cannot be used, or null */
export function ruleValueError (field: RuleField, value: string): string|null {
    if (field === 'profile') {
        return null
    }
    const regex = REGEX_VALUE.exec(value)
    if (!regex) {
        return null
    }
    const compiled = compilePattern(regex[1])
    return compiled.ok ? null : compiled.error
}

/** `*` and `?` wildcards over the whole text, in time proportional to pattern × text */
export function globMatches (glob: string, candidate: string): boolean {
    let g = 0
    let c = 0
    let star = -1
    let resume = 0
    while (c < candidate.length) {
        if (g < glob.length && (glob[g] === '?' || glob[g] === candidate[c])) {
            g++
            c++
        } else if (g < glob.length && glob[g] === '*') {
            star = g++
            resume = c
        } else if (star >= 0) {
            g = star + 1
            c = ++resume
        } else {
            return false
        }
    }
    while (glob[g] === '*') {
        g++
    }
    return g === glob.length
}

/**
 * Glob by default: `*` and `?`, the whole value, case-insensitive. `/…/` is a regular
 * expression, case-insensitive and found anywhere; one that is refused matches nothing.
 */
export function compileValue (value: string): ValueMatcher {
    const regex = REGEX_VALUE.exec(value)
    if (regex) {
        const compiled = compilePattern(regex[1])
        if (!compiled.ok) {
            return () => false
        }
        return candidate => compiled.pattern.regex.test(candidate.slice(0, 500))
    }
    const glob = value.toLowerCase()
    return candidate => globMatches(glob, candidate.slice(0, 500).toLowerCase())
}

export function ruleMatches (rule: EnvironmentRule, facts: ProfileFacts): boolean {
    if (rule.field === 'profile') {
        return !!facts.id && facts.id === rule.value
    }
    const candidates = rule.field === 'group' ? facts.groups ?? [] : [rule.field === 'name' ? facts.name : facts.host]
    const matcher = compileValue(rule.value)
    return candidates.some(x => !!x && matcher(x.trim()))
}

/** Rules are tried in order and the first that matches decides */
export function matchEnvironment (rules: EnvironmentRule[], environments: Environment[], facts: ProfileFacts): Environment|null {
    for (const rule of rules) {
        if (ruleMatches(rule, facts)) {
            const environment = environments.find(x => x.id === rule.environment)
            if (environment) {
                return environment
            }
        }
    }
    return null
}

/**
 * A choice made by hand for one terminal wins over the rules: an environment id, or null
 * for "none". `undefined` leaves it to the rules. An id that no longer exists does too.
 */
export function resolveEnvironment (
    manual: string|null|undefined,
    rules: EnvironmentRule[],
    environments: Environment[],
    facts: ProfileFacts,
): Environment|null {
    if (manual === null) {
        return null
    }
    if (manual !== undefined) {
        const chosen = environments.find(x => x.id === manual)
        if (chosen) {
            return chosen
        }
    }
    return matchEnvironment(rules, environments, facts)
}

/** Black or white, whichever reads better on `color` */
export function contrastColor (color: string): string {
    let hex = sanitizeColor(color).slice(1)
    if (hex.length === 3) {
        hex = hex.replace(/./g, '$&$&')
    }
    const channel = (at: number): number => {
        const c = parseInt(hex.slice(at, at + 2), 16) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }
    const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
    return luminance > 0.179 ? '#000000' : '#ffffff'
}

/** What the plugin remembers about one tab's colour */
export interface ColorState {
    /** True until the tab has been looked at once */
    first?: boolean
    /** The colour this plugin gave the tab */
    applied?: string
    /** The colour the tab had before that */
    saved?: string|null
}

export interface ColorQuestion {
    state: ColorState
    /** The tab's colour now */
    current: string|null
    profileColor: string|null
    /** The environment's colour, or null when the tab has no environment or tabs are not coloured */
    wanted: string|null
    environmentColors: string[]
}

/**
 * The colour a tab should have. Tabby saves a tab's colour with the tab, so a restored tab
 * can come back wearing an environment's colour: that is never taken for the tab's own, and
 * it is taken off again when no environment applies any more. A colour the user picks by
 * hand while an environment applies stays until the environment's colour changes.
 */
export function nextTabColor (q: ColorQuestion): { color: string|null, state: ColorState } {
    const { state, current, wanted } = q
    const leftOver = (color: string|null): boolean => !!color && color !== q.profileColor && q.environmentColors.includes(color)
    if (wanted) {
        if (state.applied === wanted) {
            return { color: current, state: { applied: wanted, saved: state.saved } }
        }
        const saved = state.applied !== undefined && current === state.applied
            ? state.saved ?? null
            : leftOver(current) ? q.profileColor : current
        return { color: wanted, state: { applied: wanted, saved } }
    }
    if (state.applied !== undefined) {
        return { color: current === state.applied ? state.saved ?? null : current, state: {} }
    }
    if (state.first && leftOver(current)) {
        return { color: q.profileColor, state: {} }
    }
    return { color: current, state: {} }
}
