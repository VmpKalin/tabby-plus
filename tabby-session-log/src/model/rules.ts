/** Which tabs are recorded without being asked */

export type AutoRecordRuleType = 'profile'|'group'|'name'|'host'

export interface AutoRecordRule {
    type: AutoRecordRuleType
    /** Profile ID, group ID or name, or a glob (`*`, `?`) for name and host */
    value: string
}

export interface RuleSubject {
    profileId?: string
    groupId?: string
    groupName?: string
    name?: string
    host?: string
}

export const RULE_TYPES: AutoRecordRuleType[] = ['profile', 'group', 'name', 'host']
const MAX_RULES = 200
const MAX_PATTERN_LENGTH = 256

/** Case-insensitive match of the whole text; `*` is any run of characters, `?` is one. Linear time. */
export function globMatch (pattern: string, text: string): boolean {
    const p = pattern.toLowerCase()
    const t = text.toLowerCase()
    let pi = 0
    let ti = 0
    let star = -1
    let mark = 0
    while (ti < t.length) {
        if (pi < p.length && (p[pi] === '?' || p[pi] === t[ti])) {
            pi++
            ti++
        } else if (pi < p.length && p[pi] === '*') {
            star = pi++
            mark = ti
        } else if (star >= 0) {
            pi = star + 1
            ti = ++mark
        } else {
            return false
        }
    }
    while (pi < p.length && p[pi] === '*') {
        pi++
    }
    return pi === p.length
}

/** Keeps the well-formed rules from whatever the config holds */
export function normalizeRules (value: unknown): AutoRecordRule[] {
    if (!Array.isArray(value)) {
        return []
    }
    const rules: AutoRecordRule[] = []
    for (const item of value.slice(0, MAX_RULES)) {
        const type = item?.type
        const ruleValue = item?.value
        if (!RULE_TYPES.includes(type) || typeof ruleValue !== 'string') {
            continue
        }
        const trimmed = ruleValue.trim()
        if (trimmed && trimmed.length <= MAX_PATTERN_LENGTH) {
            rules.push({ type, value: trimmed })
        }
    }
    return rules
}

/** Identifies a rule in the list of rules confirmed on this computer */
export function ruleKey (rule: AutoRecordRule): string {
    return `${rule.type}:${rule.value}`
}

/**
 * The rules that may act: those the user confirmed on this computer. The rules themselves
 * live in the config, which can be synced or imported; the confirmations do not travel with it.
 */
export function confirmedRules (rules: unknown, confirmedKeys: unknown): AutoRecordRule[] {
    const keys = new Set(Array.isArray(confirmedKeys) ? confirmedKeys.filter(x => typeof x === 'string') : [])
    return normalizeRules(rules).filter(rule => keys.has(ruleKey(rule)))
}

export function matchesRule (rule: AutoRecordRule, subject: RuleSubject): boolean {
    switch (rule.type) {
        case 'profile':
            return !!subject.profileId && subject.profileId === rule.value
        case 'group':
            return !!subject.groupId && subject.groupId === rule.value
                || !!subject.groupName && subject.groupName.toLowerCase() === rule.value.toLowerCase()
        case 'name':
            return !!subject.name && globMatch(rule.value, subject.name.substring(0, 1024))
        case 'host':
            return !!subject.host && globMatch(rule.value, subject.host.substring(0, 1024))
        default:
            return false
    }
}

export function matchesAnyRule (rules: unknown, subject: RuleSubject): boolean {
    return normalizeRules(rules).some(rule => matchesRule(rule, subject))
}
