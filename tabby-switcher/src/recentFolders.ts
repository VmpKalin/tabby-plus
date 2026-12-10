/*
 * Most-recently-used list of local working directories. Pure: no Angular or tabby imports.
 */

export interface RecentFolder {
    path: string
    /** Epoch milliseconds */
    lastUsed: number
    /** Local profile whose tab was seen there, so a WSL path reopens in WSL */
    profileId?: string
}

export interface TouchOptions {
    limit: number
    /** Windows paths: case-insensitive, either slash */
    windows: boolean
    profileId?: string
    /** Not recorded (normally the home directory, where every new tab starts) */
    ignore?: string[]
}

/** While a tab stays in one folder its entry is not rewritten more often than this */
const MIN_UPDATE_INTERVAL = 60000

/** Drops trailing separators, but keeps `/`, `C:\` and `\\server\share\` intact */
export function normalizeFolderPath (path: string, windows: boolean): string {
    path = path.trim()
    if (windows) {
        if (/^[a-z]:[\\/]*$/i.test(path)) {
            return path.substring(0, 2) + '\\'
        }
        return path.length > 1 ? path.replace(/[\\/]+$/, '') : path
    }
    return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path
}

/** Two paths with the same key are the same folder */
export function folderKey (path: string, windows: boolean): string {
    const normalized = normalizeFolderPath(path, windows)
    return windows ? normalized.replace(/\//g, '\\').toLowerCase() : normalized
}

/** Last path segment, or the whole path for a root */
export function folderTitle (path: string): string {
    const segments = path.split(/[\\/]/).filter(x => x)
    return segments.length > 1 || segments.length === 1 && !/^[a-z]:$/i.test(segments[0]) && path !== '/'
        ? segments[segments.length - 1]
        : path
}

/** Tolerates whatever a hand-edited config holds */
export function sanitizeRecentFolders (value: unknown): RecentFolder[] {
    if (!Array.isArray(value)) {
        return []
    }
    return value
        .filter(x => x && typeof x.path === 'string' && x.path)
        .map(x => ({
            path: x.path,
            lastUsed: typeof x.lastUsed === 'number' ? x.lastUsed : 0,
            ...typeof x.profileId === 'string' ? { profileId: x.profileId } : {},
        }))
}

/**
 * Moves `path` to the front of the list. Returns the new list, or null when nothing has to
 * be stored (ignored path, or the same folder seen again a moment later).
 */
export function touchRecentFolder (list: readonly RecentFolder[], path: string, now: number, options: TouchOptions): RecentFolder[]|null {
    const normalized = normalizeFolderPath(path, options.windows)
    if (!normalized) {
        return null
    }
    const key = folderKey(normalized, options.windows)
    if (options.ignore?.some(x => folderKey(x, options.windows) === key)) {
        return null
    }

    const index = list.findIndex(x => folderKey(x.path, options.windows) === key)
    if (index === 0 && now - list[0].lastUsed < MIN_UPDATE_INTERVAL && list[0].profileId === options.profileId) {
        return null
    }

    const entry: RecentFolder = { path: normalized, lastUsed: now }
    if (options.profileId) {
        entry.profileId = options.profileId
    }
    return [entry, ...list.filter((_, i) => i !== index)].slice(0, Math.max(0, options.limit))
}
