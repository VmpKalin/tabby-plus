/**
 * Saved workspaces as they are kept in the config file (`workspaces.saved`).
 * Pure: no Angular or tabby-* imports.
 */
import { TokenLike, collectLeaves, describeLeaf, isPlainObject, sanitizeToken } from './tokens'

export interface SavedWorkspace {
    id: string
    name: string
    createdAt: number
    updatedAt: number
    /** One sanitised recovery token per top-level tab, in tab-bar order */
    tabs: TokenLike[]
}

export const MAX_NAME_LENGTH = 80

export function normalizeName (name: unknown): string {
    if (typeof name !== 'string') {
        return ''
    }
    return name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH).trim()
}

function sameName (a: string, b: string): boolean {
    return a.toLocaleLowerCase() === b.toLocaleLowerCase()
}

export function findByName (list: SavedWorkspace[], name: string): SavedWorkspace|null {
    const wanted = normalizeName(name)
    return list.find(x => sameName(x.name, wanted)) ?? null
}

/** `name`, or `name (2)`, `name (3)`… when it is taken (case-insensitively) */
export function uniqueName (name: string, taken: string[]): string {
    const base = normalizeName(name)
    const isTaken = (candidate: string) => taken.some(x => sameName(x, candidate))
    if (!isTaken(base)) {
        return base
    }
    for (let n = 2; ; n++) {
        const suffix = ` (${n})`
        const candidate = base.slice(0, MAX_NAME_LENGTH - suffix.length).trim() + suffix
        if (!isTaken(candidate)) {
            return candidate
        }
    }
}

function timestamp (value: unknown, fallback: number): number {
    return typeof value === 'number' && isFinite(value) && value > 0 ? value : fallback
}

/**
 * Reads whatever is in the config (possibly hand-edited or written by another version) into
 * valid workspaces. Entries without a name or without any restorable tab are dropped;
 * duplicate ids and names are made unique so that every list operation can rely on them.
 */
export function parseWorkspaces (raw: unknown): SavedWorkspace[] {
    if (!Array.isArray(raw)) {
        return []
    }
    const result: SavedWorkspace[] = []
    const ids = new Set<string>()
    raw.forEach((item, index) => {
        if (!isPlainObject(item)) {
            return
        }
        const name = normalizeName(item.name)
        const tabs = (Array.isArray(item.tabs) ? item.tabs : [])
            .map(x => sanitizeToken(x))
            .filter((x): x is TokenLike => !!x)
        if (!name || !tabs.length) {
            return
        }
        let id = typeof item.id === 'string' && item.id ? item.id : `workspace-${index}`
        while (ids.has(id)) {
            id = `${id}-${index}`
        }
        ids.add(id)
        const createdAt = timestamp(item.createdAt, 0)
        result.push({
            id,
            name: uniqueName(name, result.map(x => x.name)),
            createdAt,
            updatedAt: timestamp(item.updatedAt, createdAt),
            tabs,
        })
    })
    return result
}

export function createWorkspace (id: string, name: string, tabs: unknown[], now: number): SavedWorkspace|null {
    const cleanTabs = tabs.map(x => sanitizeToken(x)).filter((x): x is TokenLike => !!x)
    const cleanName = normalizeName(name)
    if (!cleanName || !cleanTabs.length) {
        return null
    }
    return { id, name: cleanName, createdAt: now, updatedAt: now, tabs: cleanTabs }
}

/** Adds the workspace, or replaces the one with the same id in place */
export function upsertWorkspace (list: SavedWorkspace[], workspace: SavedWorkspace): SavedWorkspace[] {
    if (list.some(x => x.id === workspace.id)) {
        return list.map(x => x.id === workspace.id ? workspace : x)
    }
    return [...list, workspace]
}

export function removeWorkspace (list: SavedWorkspace[], id: string): SavedWorkspace[] {
    return list.filter(x => x.id !== id)
}

export type RenameError = 'empty'|'taken'|'missing'

/** Renames a workspace; refuses an empty name and a name another workspace already has */
export function renameWorkspace (list: SavedWorkspace[], id: string, name: string, now: number): { list: SavedWorkspace[], error?: RenameError } {
    const clean = normalizeName(name)
    if (!clean) {
        return { list, error: 'empty' }
    }
    if (!list.some(x => x.id === id)) {
        return { list, error: 'missing' }
    }
    if (list.some(x => x.id !== id && sameName(x.name, clean))) {
        return { list, error: 'taken' }
    }
    return { list: list.map(x => x.id === id ? { ...x, name: clean, updatedAt: now } : x) }
}

/** Replaces the tabs of an existing workspace, keeping its id, name and creation time */
export function overwriteWorkspace (list: SavedWorkspace[], id: string, tabs: unknown[], now: number): SavedWorkspace[] {
    const cleanTabs = tabs.map(x => sanitizeToken(x)).filter((x): x is TokenLike => !!x)
    if (!cleanTabs.length) {
        return list
    }
    return list.map(x => x.id === id ? { ...x, tabs: cleanTabs, updatedAt: now } : x)
}

export function countPanes (workspace: SavedWorkspace): number {
    return workspace.tabs.reduce((n, tab) => n + collectLeaves(tab).filter(x => !!x).length, 0)
}

/** How many start-up commands opening the workspace will type: panes that have one and can take it */
export function countCommands (workspace: SavedWorkspace): number {
    return workspace.tabs.reduce((n, tab) => n + collectLeaves(tab).filter(x => {
        if (!x) {
            return false
        }
        const pane = describeLeaf(x)
        return pane.acceptsCommand && !!pane.command
    }).length, 0)
}
