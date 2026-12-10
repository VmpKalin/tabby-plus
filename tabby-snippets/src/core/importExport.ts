// JSON import / export of snippets. Pure module.
import { Snippet, SnippetScope, groupNames } from './model'

export const EXPORT_FORMAT = 'tabby-plus-snippets'
export const EXPORT_VERSION = 1

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ImportedSnippet = Omit<Snippet, 'id'>

export interface ImportData {
    snippets: ImportedSnippet[]
    groups: string[]
}

export class ImportError extends Error {
    constructor (message: string) {
        super(message)
        this.name = 'ImportError'
    }
}

function isRecord (value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString (owner: Record<string, unknown>, key: string, path: string): string|undefined {
    const value = owner[key]
    if (value === undefined || value === null) {
        return undefined
    }
    if (typeof value !== 'string') {
        throw new ImportError(`${path}.${key} must be a string`)
    }
    return value.trim() || undefined
}

function optionalStringList (owner: Record<string, unknown>, key: string, path: string): string[]|undefined {
    const value = owner[key]
    if (value === undefined || value === null) {
        return undefined
    }
    if (!Array.isArray(value) || value.some(x => typeof x !== 'string')) {
        throw new ImportError(`${path}.${key} must be a list of strings`)
    }
    const items = (value as string[]).map(x => x.trim()).filter(x => x)
    const deduped = items.filter((x, i) => items.indexOf(x) === i)
    return deduped.length ? deduped : undefined
}

function requiredString (owner: Record<string, unknown>, key: string, path: string): string {
    const value = owner[key]
    if (typeof value !== 'string' || !value.trim()) {
        throw new ImportError(`${path}.${key} must be a non-empty string`)
    }
    return value
}

function parseSnippet (raw: unknown, path: string): ImportedSnippet {
    if (!isRecord(raw)) {
        throw new ImportError(`${path} must be an object`)
    }
    // Wrong types are rejected rather than repaired: a file that is not what it claims to be
    // should not be half-imported. Fields this version doesn't know are simply not copied.
    const snippet: ImportedSnippet = {
        name: requiredString(raw, 'name', path).trim(),
        command: requiredString(raw, 'command', path),
    }
    const group = optionalString(raw, 'group', path)
    if (group) {
        snippet.group = group
    }
    const tags = optionalStringList(raw, 'tags', path)
    if (tags) {
        snippet.tags = tags
    }
    const description = optionalString(raw, 'description', path)
    if (description) {
        snippet.description = description
    }
    if (raw.scope !== undefined && raw.scope !== null) {
        if (!isRecord(raw.scope)) {
            throw new ImportError(`${path}.scope must be an object`)
        }
        const scope: SnippetScope = {}
        const profileIds = optionalStringList(raw.scope, 'profileIds', `${path}.scope`)
        if (profileIds) {
            scope.profileIds = profileIds
        }
        const hostPattern = optionalString(raw.scope, 'hostPattern', `${path}.scope`)
        if (hostPattern) {
            scope.hostPattern = hostPattern
        }
        if (scope.profileIds ?? scope.hostPattern) {
            snippet.scope = scope
        }
    }
    return snippet
}

function parseJSON (text: string): unknown {
    try {
        // A UTF-8 BOM is what Windows editors like to put in front
        return JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch (error) {
        throw new ImportError(`Not a valid JSON file: ${(error as Error).message}`)
    }
}

/**
 * Accepts what `serializeSnippets` writes, or a bare JSON array of snippets (handy for a
 * hand-written file). Throws ImportError with the path of the first offending value.
 */
export function parseImport (text: string): ImportData {
    const data = parseJSON(text)
    let rawSnippets: unknown = data
    let groups: string[] = []
    if (isRecord(data)) {
        if (data.format !== undefined && data.format !== EXPORT_FORMAT) {
            throw new ImportError(`Not a snippets file (format is ${JSON.stringify(data.format)}, expected "${EXPORT_FORMAT}")`)
        }
        if (data.version !== undefined && (typeof data.version !== 'number' || data.version < 1)) {
            throw new ImportError('version must be a positive number')
        }
        if (typeof data.version === 'number' && data.version > EXPORT_VERSION) {
            throw new ImportError(`This file was written by a newer version (format version ${data.version}, this build reads up to ${EXPORT_VERSION})`)
        }
        rawSnippets = data.snippets
        groups = optionalStringList(data, 'groups', '$') ?? []
    } else if (!Array.isArray(data)) {
        throw new ImportError('Expected an object with a "snippets" list, or a list of snippets')
    }

    if (!Array.isArray(rawSnippets)) {
        throw new ImportError('$.snippets must be a list')
    }
    return {
        snippets: rawSnippets.map((x, i) => parseSnippet(x, `$.snippets[${i}]`)),
        groups,
    }
}

/** IDs stay out of the file: they only mean something inside one config */
export function serializeSnippets (snippets: Snippet[], groups: string[]): string {
    return JSON.stringify({
        format: EXPORT_FORMAT,
        version: EXPORT_VERSION,
        groups: groupNames(snippets, groups),
        snippets: snippets.map(({ id: _id, ...rest }) => rest),
    }, null, 2) + '\n'
}

function sameContent (a: ImportedSnippet, b: ImportedSnippet): boolean {
    return a.name === b.name && a.command === b.command && (a.group ?? '') === (b.group ?? '')
}

export interface MergeResult {
    snippets: Snippet[]
    groups: string[]
    added: number
    skipped: number
}

/**
 * Appends imported snippets under fresh IDs. One that already exists with the same name,
 * group and command is skipped, so importing the same file twice changes nothing.
 */
export function mergeImport (snippets: Snippet[], groups: string[], data: ImportData, newId: () => string): MergeResult {
    const result = snippets.slice()
    let added = 0
    let skipped = 0
    for (const imported of data.snippets) {
        if (result.some(x => sameContent(x, imported))) {
            skipped++
            continue
        }
        result.push({ ...imported, id: newId() })
        added++
    }
    return {
        snippets: result,
        groups: groupNames(result, [...groupNames(snippets, groups), ...data.groups]),
        added,
        skipped,
    }
}
