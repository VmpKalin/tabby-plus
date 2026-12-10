export type ErrorKind =
    'permission-denied'|'not-found'|'already-exists'|'not-empty'|'disk-full'|'quota'|
    'connection-lost'|'unsupported'|'busy'|'failure'|'cancelled'|'unknown'

export interface DescribedError {
    kind: ErrorKind
    /** English, without the path; translate before showing */
    message: string
    /** What the server or OS said, for the log and tooltips */
    detail: string
}

export type Operation = 'read'|'write'|'list'|'delete'|'rename'|'mkdir'|'chmod'|'other'

const MESSAGES: Record<ErrorKind, string> = {
    'permission-denied': 'Permission denied',
    'not-found': 'No such file or directory',
    'already-exists': 'A file or folder with this name already exists',
    'not-empty': 'The folder is not empty',
    'disk-full': 'No space left on the device',
    quota: 'Disk quota exceeded',
    'connection-lost': 'The connection was lost',
    unsupported: 'The server does not support this operation',
    busy: 'The file is in use',
    failure: 'The server reported a failure',
    cancelled: 'Cancelled',
    unknown: 'Unknown error',
}

// What OpenSSH's sftp-server answers with SSH_FX_FAILURE for, by operation. It sends no errno,
// so the most useful thing is to say what it usually means.
const FAILURE_HINTS: Partial<Record<Operation, string>> = {
    write: 'The server reported a failure while writing. The disk may be full or a quota exceeded',
    mkdir: 'The server could not create the folder. It may already exist',
    'delete': 'The server could not delete this. A folder must be empty first',
    rename: 'The server could not rename this. The new name may already be taken',
}

const NODE_CODES: Record<string, ErrorKind> = {
    EACCES: 'permission-denied',
    EPERM: 'permission-denied',
    EROFS: 'permission-denied',
    ENOENT: 'not-found',
    ENOTDIR: 'not-found',
    EEXIST: 'already-exists',
    ENOTEMPTY: 'not-empty',
    ENOSPC: 'disk-full',
    EDQUOT: 'quota',
    EBUSY: 'busy',
    ETXTBSY: 'busy',
    ECONNRESET: 'connection-lost',
    EPIPE: 'connection-lost',
    ETIMEDOUT: 'connection-lost',
}

// russh-sftp StatusCode names, as they appear in `Status(Status { status_code: X, ... })`
const SFTP_STATUS: Record<string, ErrorKind> = {
    NoSuchFile: 'not-found',
    PermissionDenied: 'permission-denied',
    Failure: 'failure',
    BadMessage: 'failure',
    NoConnection: 'connection-lost',
    ConnectionLost: 'connection-lost',
    OpUnsupported: 'unsupported',
    Eof: 'failure',
}

const TEXT_PATTERNS: [RegExp, ErrorKind][] = [
    [/cancell?ed/i, 'cancelled'],
    [/no space left|disk (is )?full|enospc/i, 'disk-full'],
    [/quota/i, 'quota'],
    [/permission denied|access (is )?denied|not permitted/i, 'permission-denied'],
    [/no such file|not found|does not exist/i, 'not-found'],
    [/already exists|file exists/i, 'already-exists'],
    [/not empty/i, 'not-empty'],
    [/unsupported|not supported/i, 'unsupported'],
    [/connection (was )?(lost|closed|reset)|channel (is )?closed|session (is )?closed|disconnect|broken pipe|timed? ?out|send ?error|recv ?error|handle is closed|destructed|sender dropped|unexpected eof|early eof/i, 'connection-lost'],
]

function textOf (error: unknown): string {
    if (error instanceof Error) {
        return error.message
    }
    if (typeof error === 'string') {
        return error
    }
    if (error && typeof error === 'object' && typeof (error as any).message === 'string') {
        return (error as any).message
    }
    return String(error)
}

/**
 * Maps what russh, the SFTP server or Node's fs threw to a message a person can act on.
 * `operation` picks a hint for the generic SSH_FX_FAILURE status.
 */
export function describeError (error: unknown, operation: Operation = 'other'): DescribedError {
    const detail = textOf(error)
    const make = (kind: ErrorKind): DescribedError => ({
        kind,
        message: kind === 'failure' ? FAILURE_HINTS[operation] ?? MESSAGES.failure : MESSAGES[kind],
        detail,
    })

    const code = error && typeof error === 'object' ? (error as any).code : undefined
    if (typeof code === 'string' && code in NODE_CODES) {
        return make(NODE_CODES[code])
    }

    const status = /status_code:\s*([A-Za-z]+)/.exec(detail)
    if (status) {
        const serverText = /error_message:\s*"((?:[^"\\]|\\.)*)"/.exec(detail)?.[1] ?? ''
        let kind: ErrorKind = SFTP_STATUS[status[1]] ?? 'unknown'
        if (kind === 'failure' || kind === 'unknown') {
            // Servers other than OpenSSH often put the real reason in the message
            for (const [pattern, patternKind] of TEXT_PATTERNS) {
                if (patternKind !== 'cancelled' && pattern.test(serverText)) {
                    kind = patternKind
                    break
                }
            }
        }
        return { ...make(kind), detail: serverText && serverText !== 'Failure' ? serverText : detail }
    }

    for (const [pattern, kind] of TEXT_PATTERNS) {
        if (pattern.test(detail)) {
            return make(kind)
        }
    }
    return { kind: 'unknown', message: detail || MESSAGES.unknown, detail }
}

export function isConnectionLost (error: unknown): boolean {
    return describeError(error).kind === 'connection-lost'
}

export function isNotFound (error: unknown): boolean {
    return describeError(error).kind === 'not-found'
}
