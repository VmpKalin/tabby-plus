/**
 * Log file names. Tab titles, profile names and host names end up here; a title is whatever
 * the remote side printed, so every piece is treated as hostile.
 */

/** The parts of `path`, `path.posix` or `path.win32` that are needed */
export interface PathModule {
    sep: string
    resolve: (...parts: string[]) => string
    relative: (from: string, to: string) => string
    isAbsolute: (p: string) => boolean
}

export const DEFAULT_TEMPLATE = '{profile}_{date}_{time}'
export const FALLBACK_NAME = 'session'
const MAX_PART_LENGTH = 60
const MAX_NAME_LENGTH = 120
/** Leaves room for "-99.part999.cast" under the 255 byte limit of common file systems */
const MAX_NAME_BYTES = 200

// C0, DEL, C1, zero-width and bidirectional formatting characters, BOM
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g
const FORBIDDEN = /[/\\:*?"<>|]/g
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\..*)?$/i

function truncate (value: string, maxLength: number, maxBytes: number): string {
    let result = ''
    let length = 0
    let bytes = 0
    // By code point, so a surrogate pair is never cut in half
    for (const char of value) {
        const size = Buffer.byteLength(char, 'utf8')
        if (length + 1 > maxLength || bytes + size > maxBytes) {
            break
        }
        result += char
        length++
        bytes += size
    }
    return result
}

function trimEdges (value: string): string {
    // Windows drops trailing dots and spaces; a leading dot hides the file, a leading dash reads as an option
    return value.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '').replace(/^-+/, '_')
}

/** Makes one piece of a file name safe: no separators, no `..`, no control characters */
export function sanitizeNamePart (value: unknown, maxLength = MAX_PART_LENGTH): string {
    if (typeof value !== 'string') {
        return ''
    }
    // Capped before any other work: a title can be megabytes long
    let result = value.substring(0, 4096)
        .replace(/\s+/g, ' ')
        .replace(INVISIBLE, '')
        .replace(FORBIDDEN, '_')
        .replace(/\.{2,}/g, '.')
    result = trimEdges(truncate(trimEdges(result), maxLength, MAX_NAME_BYTES))
    if (WINDOWS_RESERVED.test(result)) {
        result = '_' + result
    }
    return result
}

/**
 * For a finished file name: `nul.log` is the null device on Windows whatever the extension.
 * The prefix is one no later clean-up strips.
 */
export function guardReservedName (name: string): string {
    return WINDOWS_RESERVED.test(name) ? `log_${name}` : name
}

export interface FileNameValues {
    title?: string
    profile?: string
    host?: string
}

function pad (value: number): string {
    return String(value).padStart(2, '0')
}

export function formatDate (date: Date): string {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatTime (date: Date): string {
    return `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}

/**
 * File name without extension from a template with `{title}`, `{profile}`, `{host}`,
 * `{date}` and `{time}`. The template is the user's own, but it gets the same treatment,
 * so the result is always a single safe name.
 */
export function renderFileName (template: unknown, values: FileNameValues, date: Date): string {
    const source = typeof template === 'string' && template.trim() ? template : DEFAULT_TEMPLATE
    const known: Record<string, string> = {
        title: sanitizeNamePart(values.title),
        profile: sanitizeNamePart(values.profile),
        host: sanitizeNamePart(values.host),
        date: formatDate(date),
        time: formatTime(date),
    }
    const rendered = source.substring(0, 512).replace(/\{([a-z]+)\}/gi, (_, key: string) => known[key.toLowerCase()] ?? '')
    const name = sanitizeNamePart(rendered, MAX_NAME_LENGTH)
        // Pieces that came out empty leave doubled or dangling separators behind
        .replace(/([_\- ])[_\- ]+/g, '$1')
        .replace(/^[_\- ]+|[_\- ]+$/g, '')
    return guardReservedName(name || FALLBACK_NAME)
}

/**
 * The name of one file of a recording: `base.log`, `base-2.log` when the first is taken,
 * `base.part2.log` after a rotation.
 */
export function buildFileName (base: string, extension: string, attempt = 1, part = 1): string {
    return base + (attempt > 1 ? `-${attempt}` : '') + (part > 1 ? `.part${part}` : '') + '.' + extension
}

/** Whether `file` is a direct child of `directory`. Both are resolved first. */
export function isDirectChild (directory: string, file: string, pathModule: PathModule): boolean {
    const relative = pathModule.relative(pathModule.resolve(directory), pathModule.resolve(file))
    if (!relative || pathModule.isAbsolute(relative)) {
        return false
    }
    if (relative === '..' || relative.startsWith('..' + pathModule.sep)) {
        return false
    }
    return !relative.includes(pathModule.sep) && !relative.includes('/')
}
