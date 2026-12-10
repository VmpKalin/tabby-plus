// Snippet data model and the list operations behind the management UI. Pure module.

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type SnippetAction = 'insert'|'run'

export interface SnippetScope {
    /** Profile IDs (`ssh:custom:...`) the snippet belongs to */
    profileIds?: string[]
    /** ssh_config-style host patterns, see `hostPatternMatches` */
    hostPattern?: string
}

export interface Snippet {
    id: string
    name: string
    command: string
    /** Group name; empty or missing = ungrouped */
    group?: string
    tags?: string[]
    description?: string
    scope?: SnippetScope
}

export interface SnippetGroup {
    /** Empty string for the ungrouped bucket */
    name: string
    snippets: Snippet[]
}

function isRecord (value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringList (value: unknown): string[] {
    if (!Array.isArray(value)) {
        return []
    }
    const items = value.filter((x): x is string => typeof x === 'string').map(x => x.trim()).filter(x => x)
    return items.filter((x, i) => items.indexOf(x) === i)
}

/**
 * Builds a clean snippet from loosely typed data, or null when it has no usable name/command.
 * Optional fields of the wrong type are dropped and unknown fields ignored. Used for what comes
 * out of the config file, which people edit by hand.
 */
export function sanitizeSnippet (raw: unknown): Snippet|null {
    if (!isRecord(raw) || typeof raw.name !== 'string' || typeof raw.command !== 'string' || typeof raw.id !== 'string') {
        return null
    }
    if (!raw.id || !raw.name.trim() || !raw.command.trim()) {
        return null
    }
    const snippet: Snippet = { id: raw.id, name: raw.name.trim(), command: raw.command }
    if (typeof raw.group === 'string' && raw.group.trim()) {
        snippet.group = raw.group.trim()
    }
    const tags = stringList(raw.tags)
    if (tags.length) {
        snippet.tags = tags
    }
    if (typeof raw.description === 'string' && raw.description.trim()) {
        snippet.description = raw.description.trim()
    }
    if (isRecord(raw.scope)) {
        const scope: SnippetScope = {}
        const profileIds = stringList(raw.scope.profileIds)
        if (profileIds.length) {
            scope.profileIds = profileIds
        }
        if (typeof raw.scope.hostPattern === 'string' && raw.scope.hostPattern.trim()) {
            scope.hostPattern = raw.scope.hostPattern.trim()
        }
        if (scope.profileIds || scope.hostPattern) {
            snippet.scope = scope
        }
    }
    return snippet
}

export function sanitizeSnippets (raw: unknown): Snippet[] {
    if (!Array.isArray(raw)) {
        return []
    }
    const seen = new Set<string>()
    const result: Snippet[] = []
    for (const item of raw) {
        const snippet = sanitizeSnippet(item)
        if (snippet && !seen.has(snippet.id)) {
            seen.add(snippet.id)
            result.push(snippet)
        }
    }
    return result
}

export function sanitizeGroupNames (raw: unknown): string[] {
    return stringList(raw)
}

/** Listed groups in their order, then groups that only exist on snippets, in order of appearance */
export function groupNames (snippets: Snippet[], groups: string[]): string[] {
    const names = groups.map(x => x.trim()).filter(x => x)
    for (const snippet of snippets) {
        if (snippet.group) {
            names.push(snippet.group)
        }
    }
    return names.filter((x, i) => names.indexOf(x) === i)
}

/** Ungrouped first, then every group (empty ones included, so a new group shows up) */
export function groupSnippets (snippets: Snippet[], groups: string[]): SnippetGroup[] {
    const result: SnippetGroup[] = [{ name: '', snippets: snippets.filter(x => !x.group) }]
    for (const name of groupNames(snippets, groups)) {
        result.push({ name, snippets: snippets.filter(x => x.group === name) })
    }
    return result
}

/** Swaps a snippet with its previous (-1) / next (+1) neighbour inside the same group */
export function moveSnippet (snippets: Snippet[], id: string, delta: -1|1): Snippet[] {
    const index = snippets.findIndex(x => x.id === id)
    if (index === -1) {
        return snippets
    }
    const group = snippets[index].group ?? ''
    let other = index + delta
    while (other >= 0 && other < snippets.length && (snippets[other].group ?? '') !== group) {
        other += delta
    }
    if (other < 0 || other >= snippets.length) {
        return snippets
    }
    const result = snippets.slice()
    result[index] = snippets[other]
    result[other] = snippets[index]
    return result
}

export function moveGroup (snippets: Snippet[], groups: string[], name: string, delta: -1|1): string[] {
    const names = groupNames(snippets, groups)
    const index = names.indexOf(name)
    const other = index + delta
    if (index === -1 || other < 0 || other >= names.length) {
        return names
    }
    names[index] = names[other]
    names[other] = name
    return names
}

/** Renaming onto an existing group merges the two */
export function renameGroup (snippets: Snippet[], groups: string[], from: string, to: string): { snippets: Snippet[], groups: string[] } {
    to = to.trim()
    const names = groupNames(snippets, groups)
    if (!to || !names.includes(from) || from === to) {
        return { snippets, groups: names }
    }
    const renamed = names.map(x => x === from ? to : x)
    return {
        snippets: snippets.map(x => x.group === from ? { ...x, group: to } : x),
        groups: renamed.filter((x, i) => renamed.indexOf(x) === i),
    }
}

/** Removes the group only; its snippets become ungrouped */
export function removeGroup (snippets: Snippet[], groups: string[], name: string): { snippets: Snippet[], groups: string[] } {
    return {
        snippets: snippets.map(x => {
            if (x.group !== name) {
                return x
            }
            const { group: _group, ...rest } = x
            return rest
        }),
        groups: groupNames(snippets, groups).filter(x => x !== name),
    }
}

/** Puts the copy right after the original */
export function duplicateSnippet (snippets: Snippet[], id: string, newId: string, newName: string): Snippet[] {
    const index = snippets.findIndex(x => x.id === id)
    if (index === -1) {
        return snippets
    }
    const copy: Snippet = JSON.parse(JSON.stringify(snippets[index]))
    copy.id = newId
    copy.name = newName
    return [...snippets.slice(0, index + 1), copy, ...snippets.slice(index + 1)]
}

/** Replaces the snippet with the same ID, or appends it */
export function upsertSnippet (snippets: Snippet[], snippet: Snippet): Snippet[] {
    return snippets.some(x => x.id === snippet.id)
        ? snippets.map(x => x.id === snippet.id ? snippet : x)
        : [...snippets, snippet]
}

export function parseTags (text: string): string[] {
    return stringList(text.split(/[,;]/))
}
