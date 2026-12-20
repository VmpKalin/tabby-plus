/** Formatting and cleaning of what is shown about a block. No terminal output is ever rendered as HTML. */

/** Human-readable duration: `850ms`, `4.2s`, `42s`, `3m 05s`, `2h 07m`, `3d 4h` */
export function formatDuration (ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) {
        ms = 0
    }
    if (ms < 1000) {
        return `${Math.round(ms)}ms`
    }
    if (ms < 9950) {
        return `${(ms / 1000).toFixed(1)}s`
    }
    const seconds = Math.round(ms / 1000)
    if (seconds < 60) {
        return `${seconds}s`
    }
    const pad = (n: number) => n.toString().padStart(2, '0')
    if (seconds < 3600) {
        return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`
    }
    const minutes = Math.floor(seconds / 60)
    if (minutes < 24 * 60) {
        return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`
    }
    const hours = Math.floor(minutes / 60)
    return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/* eslint-disable no-control-regex */
/** CSI, OSC (up to BEL or ST), DCS/APC/PM/SOS strings and two-character escapes */
const ESCAPE_SEQUENCES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[P^_X][^\x1b]*(?:\x1b\\)?|\x1b[@-_]?/g
/** C0 and C1 controls, DEL, and the invisible characters that reorder or hide text */
const INVISIBLE = /[\x00-\x1f\x7f-\x9f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g
/* eslint-enable no-control-regex */

/** Input longer than this is cut before any cleaning, to bound the work */
const MAX_PLAIN_INPUT = 16384

/**
 * One line of plain text out of something a program printed: no escape sequences, control or
 * bidi-override characters, whitespace collapsed, at most `maxLength` characters.
 */
export function plainText (text: string|null|undefined, maxLength = 80): string {
    if (typeof text !== 'string' || maxLength <= 0) {
        return ''
    }
    const cleaned = text
        .substring(0, MAX_PLAIN_INPUT)
        .replace(ESCAPE_SEQUENCES, ' ')
        .replace(INVISIBLE, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    const characters = Array.from(cleaned)
    if (characters.length <= maxLength) {
        return cleaned
    }
    return characters.slice(0, maxLength - 1).join('').trimEnd() + '…'
}

/** Longest command line that is kept for a block */
export const MAX_COMMAND_LENGTH = 4096

/**
 * A command line as it is kept and copied: one line of plain text. A command typed on several
 * lines is joined with spaces - what is copied must never run by itself when pasted.
 */
export function plainCommand (text: string|null|undefined): string {
    return plainText(text, MAX_COMMAND_LENGTH)
}

export function exitLabel (exitCode: number|null): string {
    if (exitCode === null) {
        return 'finished'
    }
    return exitCode === 0 ? 'succeeded' : `failed (exit ${exitCode})`
}

/** Limits a setting that came from the config file to a sane number */
export function clampNumber (value: unknown, min: number, max: number, fallback: number): number {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
    if (!Number.isFinite(n)) {
        return fallback
    }
    return Math.min(max, Math.max(min, n))
}
