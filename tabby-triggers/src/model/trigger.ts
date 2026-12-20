// What a trigger is, and how one read from the config file or an import is cleaned up. Pure module.

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ScopeType = 'all'|'profiles'|'group'|'glob'

export interface TriggerScope {
    type: ScopeType
    /** For `profiles` */
    profileIds: string[]
    /** For `group`: a profile group ID */
    group: string
    /** For `glob`: patterns for the profile name or the host */
    glob: string
}

export interface TriggerHighlight {
    enabled: boolean
    /** A palette name, `#rrggbb`, or empty to leave the colour alone */
    foreground: string
    background: string
    /** The whole line instead of the matched text only */
    wholeLine: boolean
}

export interface TriggerNotification {
    enabled: boolean
    title: string
    body: string
}

/**
 * There is deliberately no action that types into the terminal or starts a program:
 * the text a trigger reacts to is whatever the other side chose to print.
 */
export interface Trigger {
    id: string
    name: string
    enabled: boolean
    /** JavaScript syntax, without the slashes */
    regex: string
    caseInsensitive: boolean
    scope: TriggerScope
    highlight: TriggerHighlight
    notify: TriggerNotification
    markActivity: boolean
    bell: boolean
}

export const MAX_TRIGGERS = 100
export const MAX_NAME_LENGTH = 80
export const MAX_REGEX_LENGTH = 500
export const MAX_TEMPLATE_LENGTH = 200
export const MAX_GLOB_LENGTH = 300
export const MAX_SCOPE_PROFILES = 200

export const DEFAULT_NOTIFICATION_TITLE = '{trigger}'
export const DEFAULT_NOTIFICATION_BODY = '{tab}: {match}'

/** Colours that read well both as a background and as text; xterm takes `#rrggbb` only */
export const PALETTE: Record<string, string> = {
    red: '#d13438',
    amber: '#f5a524',
    yellow: '#ffe066',
    green: '#2fa84f',
    cyan: '#22b8cf',
    blue: '#3b82f6',
    magenta: '#c154c1',
    white: '#ffffff',
    grey: '#8a8f98',
    black: '#000000',
}

/** @returns `#rrggbb`, or null when the value is empty or not a colour */
export function resolveColor (value: unknown): string|null {
    if (typeof value !== 'string') {
        return null
    }
    const text = value.trim().toLowerCase()
    if (Object.prototype.hasOwnProperty.call(PALETTE, text)) {
        return PALETTE[text]
    }
    if (/^#[0-9a-f]{6}$/.test(text)) {
        return text
    }
    if (/^#[0-9a-f]{3}$/.test(text)) {
        return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`
    }
    return null
}

/** What is stored: a palette name or `#rrggbb`, empty for anything else */
function cleanColor (value: unknown): string {
    if (typeof value !== 'string') {
        return ''
    }
    const text = value.trim().toLowerCase()
    if (Object.prototype.hasOwnProperty.call(PALETTE, text)) {
        return text
    }
    return resolveColor(text) ?? ''
}

function cleanString (value: unknown, maxLength: number, fallback = ''): string {
    return typeof value === 'string' ? value.slice(0, maxLength) : fallback
}

function isRecord (value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function emptyScope (): TriggerScope {
    return { type: 'all', profileIds: [], group: '', glob: '' }
}

export function newTrigger (id: string): Trigger {
    return {
        id,
        name: '',
        enabled: true,
        regex: '',
        caseInsensitive: false,
        scope: emptyScope(),
        highlight: { enabled: true, foreground: '', background: 'amber', wholeLine: false },
        notify: { enabled: false, title: DEFAULT_NOTIFICATION_TITLE, body: DEFAULT_NOTIFICATION_BODY },
        markActivity: false,
        bell: false,
    }
}

function normalizeScope (raw: unknown): TriggerScope {
    const scope = emptyScope()
    if (!isRecord(raw)) {
        return scope
    }
    if (raw.type === 'profiles' || raw.type === 'group' || raw.type === 'glob') {
        scope.type = raw.type
    }
    if (Array.isArray(raw.profileIds)) {
        scope.profileIds = raw.profileIds
            .filter((x): x is string => typeof x === 'string' && !!x && x.length <= 200)
            .slice(0, MAX_SCOPE_PROFILES)
    }
    scope.group = cleanString(raw.group, 200)
    scope.glob = cleanString(raw.glob, MAX_GLOB_LENGTH)
    return scope
}

/**
 * Builds a well-formed trigger out of anything: the config file is hand-editable and an import
 * file comes from somewhere else. Unknown fields are dropped, so nothing but the actions above
 * can be smuggled in. The regular expression is only length-capped here; whether it may run is
 * decided by `checkRegex`.
 *
 * @returns null when there is no trigger to speak of
 */
export function normalizeTrigger (raw: unknown, fallbackId: string): Trigger|null {
    if (!isRecord(raw)) {
        return null
    }
    const base = newTrigger(fallbackId)
    const highlight = isRecord(raw.highlight) ? raw.highlight : {}
    const notify = isRecord(raw.notify) ? raw.notify : {}
    const id = typeof raw.id === 'string' && /^[\w.:-]{1,80}$/.test(raw.id) ? raw.id : fallbackId
    return {
        id,
        name: cleanString(raw.name, MAX_NAME_LENGTH).trim(),
        enabled: raw.enabled === true,
        regex: cleanString(raw.regex, MAX_REGEX_LENGTH + 1),
        caseInsensitive: raw.caseInsensitive === true,
        scope: normalizeScope(raw.scope),
        highlight: {
            enabled: highlight.enabled === true,
            foreground: cleanColor(highlight.foreground),
            background: cleanColor(highlight.background),
            wholeLine: highlight.wholeLine === true,
        },
        notify: {
            enabled: notify.enabled === true,
            title: cleanString(notify.title, MAX_TEMPLATE_LENGTH, base.notify.title),
            body: cleanString(notify.body, MAX_TEMPLATE_LENGTH, base.notify.body),
        },
        markActivity: raw.markActivity === true,
        bell: raw.bell === true,
    }
}

/** Cleans up a whole list, keeping IDs unique */
export function normalizeTriggers (raw: unknown, newId: () => string): Trigger[] {
    if (!Array.isArray(raw)) {
        return []
    }
    const result: Trigger[] = []
    const seen = new Set<string>()
    for (const item of raw.slice(0, MAX_TRIGGERS)) {
        const trigger = normalizeTrigger(item, newId())
        if (!trigger) {
            continue
        }
        if (seen.has(trigger.id)) {
            trigger.id = newId()
        }
        seen.add(trigger.id)
        result.push(trigger)
    }
    return result
}

/** Shipped switched off, as examples. Nothing here reacts to a credential prompt. */
export function exampleTriggers (): Trigger[] {
    const make = (id: string, name: string, regex: string, extra: Partial<Trigger>): Trigger => ({
        ...newTrigger(id),
        name,
        regex,
        enabled: false,
        ...extra,
    })
    return [
        make('example-errors', 'Errors', 'error|fatal|panic|exception', {
            caseInsensitive: true,
            highlight: { enabled: true, foreground: 'white', background: 'red', wholeLine: false },
        }),
        make('example-warnings', 'Warnings', 'warn(ing)?', {
            caseInsensitive: true,
            highlight: { enabled: true, foreground: 'black', background: 'amber', wholeLine: false },
        }),
        make('example-failed', 'Failed', '\\bFAILED\\b|\\bfailed\\b', {
            highlight: { enabled: true, foreground: 'red', background: '', wholeLine: true },
        }),
    ]
}
