import { shQuote } from '../paths'

export interface RemoteCapabilities {
    /** `tail` and `head` exist: a file can be read from an offset over an exec channel */
    offsetRead: boolean
    /** `sha256sum` exists */
    sha256: boolean
}

const OFFSET_MARK = 'tabby-offset-ok'
const SHA256_MARK = 'tabby-sha256-ok'

/**
 * One command that reports what the remote shell offers. On a server without a POSIX shell
 * (Windows OpenSSH with cmd.exe, SFTP-only accounts) it fails or prints nothing, which
 * reads as "no capabilities".
 */
export const CAPABILITY_PROBE =
    `command -v tail >/dev/null 2>&1 && command -v head >/dev/null 2>&1 && echo ${OFFSET_MARK}; ` +
    `command -v sha256sum >/dev/null 2>&1 && echo ${SHA256_MARK}`

export function parseCapabilities (output: string): RemoteCapabilities {
    const lines = output.split(/\r?\n/).map(x => x.trim())
    return {
        offsetRead: lines.includes(OFFSET_MARK),
        sha256: lines.includes(SHA256_MARK),
    }
}

// A leading "-" would be read as an option. "--" is not understood by every tail/head, "./" is.
function operand (path: string): string {
    return shQuote(path.startsWith('-') ? `./${path}` : path)
}

/**
 * Prints `length` bytes of `path` starting at byte `offset` (0-based) on stdout.
 * `tail -c +N` counts from 1 and seeks on regular files, so the skipped part costs nothing.
 */
export function offsetReadCommand (path: string, offset: number, length: number): string {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) {
        throw new Error('Invalid byte range')
    }
    return `tail -c +${offset + 1} ${operand(path)} | head -c ${length}`
}

export function sha256Command (path: string): string {
    return `sha256sum ${operand(path)}`
}

/** Extracts the digest from `sha256sum` output; null when there is none */
export function parseSha256 (output: string): string|null {
    // A name with a backslash or newline makes GNU sha256sum prefix the line with "\"
    const match = /^\\?([0-9a-fA-F]{64})(\s|$)/m.exec(output)
    return match ? match[1].toLowerCase() : null
}
