export interface FileEntry {
    name: string
    path: string
    /** For a symlink: whether it points at a directory */
    isDirectory: boolean
    isSymlink: boolean
    size: number
    /** Milliseconds since the epoch, 0 when unknown */
    modified: number
    /** POSIX permission bits, 0 when unknown */
    mode: number
    linkTarget?: string
    /** Symlink whose target could not be read */
    broken?: boolean
    /** A Windows drive in the drive list */
    isDrive?: boolean
}

export type SortColumn = 'name'|'size'|'modified'|'mode'

export interface SortOrder {
    column: SortColumn
    ascending: boolean
}

export interface ListFilter {
    text: string
    showHidden: boolean
}

/** What a list row binds to: everything is precomputed so that scrolling does no formatting */
export interface DisplayRow {
    entry: FileEntry
    icon: string
    sizeText: string
    modifiedText: string
    modeText: string
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function isHidden (entry: FileEntry): boolean {
    return entry.name.startsWith('.')
}

export function filterEntries (entries: FileEntry[], filter: ListFilter): FileEntry[] {
    const needle = filter.text.trim().toLowerCase()
    if (!needle && filter.showHidden) {
        return entries
    }
    return entries.filter(entry =>
        (filter.showHidden || !isHidden(entry)) &&
        (!needle || entry.name.toLowerCase().includes(needle)))
}

/** Directories always come first; the name breaks ties so that the order is stable */
export function sortEntries (entries: FileEntry[], order: SortOrder): FileEntry[] {
    const direction = order.ascending ? 1 : -1
    const key = (entry: FileEntry): number => {
        switch (order.column) {
            case 'size': return entry.isDirectory ? 0 : entry.size
            case 'modified': return entry.modified
            case 'mode': return entry.mode & 0o7777
            default: return 0
        }
    }
    return [...entries].sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) {
            return a.isDirectory ? -1 : 1
        }
        const byKey = key(a) - key(b)
        if (byKey !== 0) {
            return byKey * direction
        }
        const byName = collator.compare(a.name, b.name)
        return order.column === 'name' ? byName * direction : byName
    })
}

/** "drwxr-xr-x", with setuid/setgid/sticky shown as in ls */
export function formatMode (mode: number, isDirectory: boolean, isSymlink: boolean): string {
    if (!mode) {
        return ''
    }
    const bit = (mask: number, char: string): string => mode & mask ? char : '-'
    const special = (execMask: number, specialMask: number, char: string): string => {
        if (mode & specialMask) {
            return mode & execMask ? char : char.toUpperCase()
        }
        return bit(execMask, 'x')
    }
    // d wins over l: a link to a directory is shown as a directory with a link icon
    return (isSymlink ? 'l' : isDirectory ? 'd' : '-') +
        bit(0o400, 'r') + bit(0o200, 'w') + special(0o100, 0o4000, 's') +
        bit(0o040, 'r') + bit(0o020, 'w') + special(0o010, 0o2000, 's') +
        bit(0o004, 'r') + bit(0o002, 'w') + special(0o001, 0o1000, 't')
}

/** Permission bits as octal text: "755", or four digits when a special bit is set */
export function modeToOctal (mode: number): string {
    const bits = mode & 0o7777
    return bits.toString(8).padStart(bits > 0o777 ? 4 : 3, '0')
}

/** Parses "755" / "0755" / "4755"; null when it is not a valid mode */
export function parseOctal (text: string): number|null {
    const trimmed = text.trim()
    if (!/^[0-7]{3,4}$/.test(trimmed)) {
        return null
    }
    return parseInt(trimmed, 8)
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

export function formatSize (bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return ''
    }
    let value = bytes
    let unit = 0
    while (value >= 1024 && unit < UNITS.length - 1) {
        value /= 1024
        unit++
    }
    return unit === 0 ? `${value} B` : `${value.toFixed(value >= 100 ? 0 : 1)} ${UNITS[unit]}`
}

function pad (n: number): string {
    return n < 10 ? `0${n}` : String(n)
}

export function formatTime (ms: number): string {
    if (!ms) {
        return ''
    }
    const d = new Date(ms)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function iconFor (entry: FileEntry): string {
    if (entry.isDrive) {
        return 'fas fa-hdd'
    }
    if (entry.broken) {
        return 'fas fa-unlink text-danger'
    }
    if (entry.isDirectory) {
        return 'fas fa-folder text-info'
    }
    return 'far fa-file'
}

export function toDisplayRow (entry: FileEntry): DisplayRow {
    return {
        entry,
        icon: iconFor(entry),
        sizeText: entry.isDirectory ? '' : formatSize(entry.size),
        modifiedText: formatTime(entry.modified),
        modeText: formatMode(entry.mode, entry.isDirectory, entry.isSymlink),
    }
}

export function buildRows (entries: FileEntry[], filter: ListFilter, order: SortOrder): DisplayRow[] {
    return sortEntries(filterEntries(entries, filter), order).map(toDisplayRow)
}
