/**
 * The list of parked tabs as plain data, and how it is stored between app runs.
 * Pure: no Angular or tabby-* imports.
 */
import { TokenLike, describeToken, isPlainObject, sanitizeParkedToken } from './tokens'

export interface ParkedRecord {
    id: string
    title: string
    host?: string
    cwd?: string
    paneCount: number
    /** Epoch ms */
    parkedAt: number
    /** True when the tab printed something after it was parked */
    hasActivity: boolean
    /** Epoch ms of the last output seen while parked */
    lastActivity?: number
    /** True when the process that was running at parking time has ended */
    processDone: boolean
    /**
     * True while the tab is running in this window. False for a tab remembered from a
     * previous run: it is only re-created from `token` when it is unparked.
     */
    live: boolean
    /** Latest recovery token; `null` until the first one has been collected */
    token: TokenLike|null
}

export const PARKED_STORAGE_VERSION = 1

export function newRecord (id: string, title: string, now: number): ParkedRecord {
    return { id, title, paneCount: 1, parkedAt: now, hasActivity: false, processDone: false, live: true, token: null }
}

export function addRecord (list: ParkedRecord[], record: ParkedRecord): ParkedRecord[] {
    return [...list.filter(x => x.id !== record.id), record]
}

export function removeRecord (list: ParkedRecord[], id: string): ParkedRecord[] {
    return list.filter(x => x.id !== id)
}

export function patchRecord (list: ParkedRecord[], id: string, patch: Partial<ParkedRecord>): ParkedRecord[] {
    return list.map(x => x.id === id ? { ...x, ...patch, id } : x)
}

export function markActivity (list: ParkedRecord[], id: string, now: number): ParkedRecord[] {
    return patchRecord(list, id, { hasActivity: true, lastActivity: now })
}

/** Stores a fresh token and refreshes what is shown from it (host, folder, pane count) */
export function applyToken (list: ParkedRecord[], id: string, token: TokenLike|null): ParkedRecord[] {
    if (!token) {
        return list
    }
    const description = describeToken(token)
    return patchRecord(list, id, {
        token,
        host: description.host,
        cwd: description.cwd,
        paneCount: description.paneCount,
    })
}

export interface ParkedSummary {
    count: number
    /** Parked tabs with unseen output or a finished process */
    attention: number
}

export function summarize (list: ParkedRecord[]): ParkedSummary {
    return {
        count: list.length,
        attention: list.filter(x => x.hasActivity || x.processDone).length,
    }
}

/**
 * Tabs without a token cannot be re-created and are left out. The tokens are snapshots of
 * whole profiles, so they are stored without credentials and login scripts, like the tokens of
 * a saved workspace - see sanitizeParkedToken().
 */
export function serializeParked (list: ParkedRecord[]): string {
    const tabs: Record<string, unknown>[] = []
    for (const record of list) {
        const token = sanitizeParkedToken(record.token)
        if (token) {
            tabs.push({ id: record.id, title: record.title, parkedAt: record.parkedAt, token })
        }
    }
    return JSON.stringify({ version: PARKED_STORAGE_VERSION, tabs })
}

/**
 * Reads the stored list back. Everything comes back as not running (`live: false`).
 * Unreadable or foreign data yields an empty list instead of an error: losing the parked
 * list must never stop the app from starting.
 */
export function deserializeParked (raw: unknown, now: number): ParkedRecord[] {
    if (typeof raw !== 'string' || !raw) {
        return []
    }
    let data: unknown = null
    try {
        data = JSON.parse(raw)
    } catch {
        return []
    }
    if (!isPlainObject(data) || data.version !== PARKED_STORAGE_VERSION || !Array.isArray(data.tabs)) {
        return []
    }
    let result: ParkedRecord[] = []
    data.tabs.forEach((item: unknown, index: number) => {
        // Cleaned on the way in as well: the stored list may come from a version that kept everything
        const token = isPlainObject(item) ? sanitizeParkedToken(item.token) : null
        if (!isPlainObject(item) || !token) {
            return
        }
        const description = describeToken(token)
        let id = typeof item.id === 'string' && item.id ? item.id : `restored-${index}`
        if (result.some(x => x.id === id)) {
            id = `${id}-${index}`
        }
        const record: ParkedRecord = {
            ...newRecord(id, typeof item.title === 'string' && item.title ? item.title : description.title, now),
            parkedAt: typeof item.parkedAt === 'number' && isFinite(item.parkedAt) ? item.parkedAt : now,
            live: false,
        }
        result = applyToken(addRecord(result, record), id, token)
    })
    return result
}

/** Compact, language-neutral age such as `45s`, `12m`, `3h`, `2d` */
export function formatAge (from: number, now: number): string {
    const seconds = Math.max(0, Math.floor((now - from) / 1000))
    if (seconds < 60) {
        return `${seconds}s`
    }
    if (seconds < 3600) {
        return `${Math.floor(seconds / 60)}m`
    }
    if (seconds < 86400) {
        return `${Math.floor(seconds / 3600)}h`
    }
    return `${Math.floor(seconds / 86400)}d`
}

const PARKED_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M1 2h14v3H1z M2 6h12v8H2z M6 8v1.5h4V8z"/></svg>'

/**
 * Markup for the toolbar button: the icon, plus a count badge once something is parked.
 * The badge turns to the warning colour when a parked tab wants attention. Styles are
 * inline because the toolbar injects this as raw HTML outside any component's styles.
 */
export function toolbarIconHTML (summary: ParkedSummary): string {
    if (!summary.count) {
        return PARKED_ICON
    }
    const colors = summary.attention
        ? 'background:var(--bs-warning,#f0ad4e);color:#000'
        : 'background:rgba(128,128,128,.45);color:#fff'
    const badge = `<span style="position:absolute;top:-7px;right:-9px;min-width:14px;padding:0 3px;border-radius:7px;font-size:9px;line-height:14px;text-align:center;${colors}">${summary.count > 99 ? '99+' : summary.count}</span>`
    return `<span style="position:relative;display:inline-flex">${PARKED_ICON}${badge}</span>`
}
