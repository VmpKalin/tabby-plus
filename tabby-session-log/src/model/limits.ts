/** Decisions about how much is kept: in memory, per file and in the log folder */

/**
 * Bounds what waits in memory for the disk. Once the limit is reached, output is dropped
 * (and counted) until the backlog has drained to the resume mark, so a flood is cut out in
 * one piece and not in fragments.
 */
export class WriteBudget {
    private pendingBytes = 0
    private droppedBytes = 0
    private dropping = false
    private resumeBytes: number

    constructor (private maxPendingBytes: number, resumeBytes?: number) {
        this.resumeBytes = Math.min(resumeBytes ?? Math.floor(maxPendingBytes / 2), maxPendingBytes)
    }

    get pending (): number { return this.pendingBytes }
    get dropped (): number { return this.droppedBytes }

    /** Whether new output may be queued right now */
    accepts (): boolean {
        if (this.dropping && this.pendingBytes <= this.resumeBytes) {
            this.dropping = false
        }
        if (!this.dropping && this.pendingBytes >= this.maxPendingBytes) {
            this.dropping = true
        }
        return !this.dropping
    }

    add (bytes: number): void {
        this.pendingBytes += bytes
    }

    /** Bytes that reached the disk (or were given up on) */
    done (bytes: number): void {
        this.pendingBytes = Math.max(0, this.pendingBytes - bytes)
    }

    drop (bytes: number): void {
        this.droppedBytes += bytes
    }

    /** How much was dropped since the last call; 0 while still dropping, so there is one marker per gap */
    takeDropped (force = false): number {
        if (!this.droppedBytes || !force && !this.accepts()) {
            return 0
        }
        const dropped = this.droppedBytes
        this.droppedBytes = 0
        return dropped
    }
}

/** Whether to start a new file before writing `incoming` bytes. An empty file is never rotated. */
export function shouldRotate (currentSize: number, incoming: number, maxFileBytes: number): boolean {
    if (!(maxFileBytes > 0)) {
        return false
    }
    return currentSize > 0 && currentSize + incoming > maxFileBytes
}

export function megabytes (value: unknown, fallback: number): number {
    const number = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
    return Math.floor(number * 1024 * 1024)
}

export interface LogFileInfo {
    name: string
    size: number
    modifiedAt: number
}

export interface RetentionOptions {
    now: number
    /** 0 keeps files forever */
    retentionDays: number
    /** 0 means no limit */
    maxTotalBytes: number
    /** Files being written right now */
    inUse: Set<string>
}

export const LOG_EXTENSIONS = ['log', 'cast']

export function isLogFileName (name: string): boolean {
    const dot = name.lastIndexOf('.')
    return dot > 0 && LOG_EXTENSIONS.includes(name.substring(dot + 1).toLowerCase())
}

/** Every text log starts with this */
export const TEXT_LOG_PREFIX = '[session log] '
/** Every .cast header carries this in its `env`, which the format defines as a map of strings */
export const CAST_ENV_MARK = 'TABBY_SESSION_LOG'
/** How much of a file to read to tell; a header is far shorter */
export const OWN_HEAD_BYTES = 4096

/** Whether a file that starts with `head` was written by this plugin */
export function isOwnLogHead (name: string, head: string): boolean {
    const extension = name.substring(name.lastIndexOf('.') + 1).toLowerCase()
    if (extension === 'log') {
        return head.startsWith(TEXT_LOG_PREFIX)
    }
    if (extension !== 'cast') {
        return false
    }
    const end = head.indexOf('\n')
    if (end < 0) {
        return false
    }
    try {
        const header = JSON.parse(head.substring(0, end))
        return header?.version === 2 && header.env?.[CAST_ENV_MARK] === '1'
    } catch {
        return false
    }
}

/**
 * Names of the files to delete. The caller passes only files this plugin wrote. Nothing is returned unless the user set a retention time
 * or a total size; files in use and files that are not logs are never listed.
 */
export function planRetention (files: LogFileInfo[], options: RetentionOptions): string[] {
    const candidates = files
        .filter(x => isLogFileName(x.name) && !options.inUse.has(x.name))
        .sort((a, b) => a.modifiedAt - b.modifiedAt)
    const remove = new Set<string>()
    if (options.retentionDays > 0) {
        const cutoff = options.now - options.retentionDays * 24 * 3600 * 1000
        for (const file of candidates) {
            if (file.modifiedAt < cutoff) {
                remove.add(file.name)
            }
        }
    }
    if (options.maxTotalBytes > 0) {
        let total = files.filter(x => isLogFileName(x.name) && !remove.has(x.name)).reduce((sum, x) => sum + x.size, 0)
        for (const file of candidates) {
            if (total <= options.maxTotalBytes) {
                break
            }
            if (!remove.has(file.name)) {
                remove.add(file.name)
                total -= file.size
            }
        }
    }
    return candidates.filter(x => remove.has(x.name)).map(x => x.name)
}
