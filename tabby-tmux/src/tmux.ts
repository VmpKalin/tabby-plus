// Pure helpers: no Angular or tabby-* imports, so they run under the unit test loader.

export const DEFAULT_TMUX_SESSION_NAME = 'main'

export interface TmuxSessionInfo {
    name: string
    windows: number
    /** Number of clients attached right now */
    attachedClients: number
    /** Epoch milliseconds, 0 when tmux did not report it */
    created: number
    /** Epoch milliseconds of the last activity in the session, 0 when unknown */
    lastActivity: number
}

/**
 * - `ok`: tmux answered with at least one session
 * - `no-server`: tmux is installed but nothing is running, i.e. zero sessions
 * - `no-tmux`: tmux is not installed (or not on the PATH of a non-interactive shell)
 * - `error`: anything else, see `message`
 */
export type TmuxListStatus = 'ok' | 'no-server' | 'no-tmux' | 'error'

export interface TmuxListResult {
    status: TmuxListStatus
    sessions: TmuxSessionInfo[]
    message?: string
}

const LIST_MARKER = 'TBYTMUX'

/**
 * One line per session. The marker lets us ignore whatever a remote rc file prints, and the
 * name comes last: tmux never lets a `:` into a session name, but being last it would not
 * matter if it did.
 */
export const TMUX_LIST_FORMAT = `${LIST_MARKER}:#{session_windows}:#{session_attached}:#{session_created}:#{session_activity}:#{session_name}`

function seconds (value: string): number {
    const n = parseInt(value, 10)
    return Number.isFinite(n) && n > 0 ? n * 1000 : 0
}

export function parseTmuxListOutput (stdout: string, stderr = ''): TmuxListResult {
    const sessions: TmuxSessionInfo[] = []
    for (const rawLine of stdout.split('\n')) {
        const line = rawLine.replace(/\r$/, '')
        if (!line.startsWith(LIST_MARKER + ':')) {
            continue
        }
        const parts = line.split(':')
        if (parts.length < 6) {
            continue
        }
        const name = parts.slice(5).join(':')
        const windows = parseInt(parts[1], 10)
        if (!name || !Number.isFinite(windows)) {
            continue
        }
        sessions.push({
            name,
            windows,
            attachedClients: parseInt(parts[2], 10) || 0,
            created: seconds(parts[3]),
            lastActivity: seconds(parts[4]),
        })
    }
    if (sessions.length) {
        return { status: 'ok', sessions }
    }

    // There is no exit status to go by (russh does not expose it), only text.
    // With a PTY-less exec the errors arrive on stderr, but be liberal and look at both.
    const text = `${stderr}\n${stdout}`
    // "no server running on /tmp/tmux-1000/default" after the last session ended,
    // "error connecting to /tmp/tmux-1000/default (No such file or directory)" before the first one
    if (/no server running|error connecting to|no sessions/i.test(text)) {
        return { status: 'no-server', sessions }
    }
    if (/command not found|not found|no such file or directory|not recognized|unknown command|cannot find/i.test(text)) {
        return { status: 'no-tmux', sessions }
    }
    const message = text.split('\n').map(x => x.trim()).find(x => !!x)
    return { status: 'error', sessions, message: message ?? 'tmux did not answer' }
}

/**
 * Checks a name the user typed for a new or renamed session and returns the name tmux will use.
 * tmux itself rewrites `.` and `:` to `_` (they are its target separators); doing it here keeps
 * what we show in step with `list-sessions`. Throws with a user-readable message otherwise.
 */
export function validateTmuxSessionName (input: string): string {
    const name = input.trim()
    if (!name) {
        throw new Error('The session name cannot be empty')
    }
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(name)) {
        throw new Error('The session name cannot contain control characters')
    }
    if (name.length > 200) {
        throw new Error('The session name is too long')
    }
    return name.replace(/[.:]/g, '_')
}

/** What a profile's `tmuxSession` value resolves to; mirrors tabby-ssh. `null` when tmux is off or the value is unusable. */
export function resolveProfileTmuxSession (value: unknown): string | null {
    if (typeof value !== 'string') {
        return null
    }
    if (!value.trim()) {
        return DEFAULT_TMUX_SESSION_NAME
    }
    try {
        return validateTmuxSessionName(value)
    } catch {
        return null
    }
}

/** `=name` makes tmux match the session name exactly instead of by prefix or pattern */
function exactTarget (sessionName: string): string {
    return `=${sessionName}`
}

// The builders return argv after `tmux`. `-u` everywhere: without a UTF-8 locale (the norm for
// an exec channel) tmux prints every non-ASCII character of a session name as `_`.

export function tmuxListArgs (): string[] {
    return ['-u', 'list-sessions', '-F', TMUX_LIST_FORMAT]
}

export function tmuxCreateArgs (sessionName: string): string[] {
    return ['-u', 'new-session', '-d', '-s', sessionName]
}

/** Attach, creating the session if it has disappeared in the meantime. Needs a terminal. */
export function tmuxAttachArgs (sessionName: string): string[] {
    return ['-u', 'new-session', '-A', '-s', sessionName]
}

export function tmuxRenameArgs (sessionName: string, newName: string): string[] {
    // `--` so a new name starting with a dash is not read as an option
    return ['-u', 'rename-session', '-t', exactTarget(sessionName), '--', newName]
}

export function tmuxKillArgs (sessionName: string): string[] {
    return ['-u', 'kill-session', '-t', exactTarget(sessionName)]
}

/** Quotes a string as one word for a POSIX shell (the form is also valid in fish and csh) */
export function quotePosixShellArg (arg: string): string {
    return `'${arg.replace(/'/g, `'\\''`)}'`
}

/** Command line for an SSH exec request, which the remote login shell parses */
export function tmuxShellCommand (args: string[]): string {
    return ['tmux', ...args].map(x => /^[A-Za-z0-9_-]+$/.test(x) ? x : quotePosixShellArg(x)).join(' ')
}

/**
 * wsl.exe writes its own messages and lists in UTF-16LE unless `WSL_UTF8=1` is set, while a
 * Linux program it runs passes UTF-8 through, so detect rather than assume.
 */
export function decodeWslOutput (output: Uint8Array): string {
    const buffer = Buffer.from(output.buffer, output.byteOffset, output.byteLength)
    const hasUtf16Bom = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe
    let nulAtOddOffsets = 0
    for (let i = 1; i < buffer.length; i += 2) {
        if (buffer[i] === 0) {
            nulAtOddOffsets++
        }
    }
    // Mostly-Latin UTF-16LE text has a NUL in every second byte; UTF-8 never contains NUL
    const text = hasUtf16Bom || buffer.length >= 2 && nulAtOddOffsets >= buffer.length / 4
        ? buffer.toString('utf16le')
        : buffer.toString('utf8')
    return text.replace(/^﻿/, '')
}

export interface SSHHostKeyOptions {
    user?: string | null
    host: string
    port?: number | null
    jumpHost?: string | null
    proxyCommand?: string | null
    socksProxyHost?: string | null
    socksProxyPort?: number | null
    httpProxyHost?: string | null
    httpProxyPort?: number | null
}

/**
 * Groups the tabs that most likely talk to the same tmux server: the same account on the same
 * address, reached the same way. It is a label, not proof: a load balancer or a proxy command can
 * put two machines behind one key, which is why the service also remembers the connection a
 * list came from before it kills or renames anything.
 */
export function sshHostKey (options: SSHHostKeyOptions): string {
    let key = `${options.user ?? ''}@${options.host.trim().toLowerCase()}:${options.port ?? 22}`
    // The same private address behind two different jump hosts or proxies is two machines
    if (options.jumpHost) {
        key += ` via ${options.jumpHost}`
    }
    if (options.proxyCommand?.trim()) {
        key += ` via command ${options.proxyCommand.trim()}`
    }
    if (options.socksProxyHost) {
        key += ` via socks ${options.socksProxyHost.trim().toLowerCase()}:${options.socksProxyPort ?? 1080}`
    }
    if (options.httpProxyHost) {
        key += ` via http ${options.httpProxyHost.trim().toLowerCase()}:${options.httpProxyPort ?? 8080}`
    }
    return key
}

const DONE_MARKER = 'TBYTMUXDONE'

/**
 * Command line for a tmux command that prints nothing on success, over an SSH exec request.
 * There is no exit status to go by there, so the shell is asked to print a marker when tmux
 * succeeded (`&&` is understood by sh, bash, zsh, fish and csh alike).
 */
export function tmuxCheckedShellCommand (args: string[]): string {
    return `${tmuxShellCommand(args)} && echo ${DONE_MARKER}`
}

/**
 * Whether a command run for its effect failed: `null` when it worked, otherwise the message to
 * show. With an exit status that decides; without one the marker does, so whatever a remote rc
 * file prints does not turn a successful kill or rename into an error.
 */
export function checkedCommandError (result: { stdout: string, stderr: string, exitCode?: number | null }): string | null {
    const lines = `${result.stderr}\n${result.stdout}`.split('\n').map(x => x.trim()).filter(x => !!x)
    if (typeof result.exitCode === 'number') {
        return result.exitCode === 0 ? null : lines[0] ?? `tmux failed (exit status ${result.exitCode})`
    }
    if (result.stdout.split('\n').some(x => x.trim() === DONE_MARKER)) {
        return null
    }
    return lines[0] ?? 'tmux did not confirm the command'
}

/**
 * A host reached over SSH that answered "no tmux here" or with an error is left alone until the
 * user asks again: on a bastion with a forced command, a session recorder or an appliance every
 * further exec request is at best noise in somebody's audit log.
 */
export function isAutoRefreshPaused (kind: 'ssh' | 'wsl' | 'local', status: TmuxListStatus): boolean {
    return kind === 'ssh' && (status === 'no-tmux' || status === 'error')
}

/** Parses `wsl.exe --list --quiet` output into distro names */
export function parseWslDistroList (output: Uint8Array): string[] {
    const names: string[] = []
    for (const line of decodeWslOutput(output).split(/\r?\n/)) {
        const name = line.replace(/\0/g, '').trim()
        // Anything with a space is a message ("Windows Subsystem for Linux has no installed distributions"),
        // not a distro name. Docker Desktop's distros are appliances without a usable userland.
        if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('docker-desktop')) {
            continue
        }
        if (!names.includes(name)) {
            names.push(name)
        }
    }
    return names
}

/** argv for wsl.exe that runs tmux in a distro directly, without a shell in between that would re-parse the name */
export function wslTmuxArgs (distro: string, tmuxArgs: string[]): string[] {
    return ['-d', distro, '--exec', 'tmux', ...tmuxArgs]
}

/** "5 min ago" style age of a timestamp (epoch milliseconds) */
export function formatAge (timestamp: number, now: number): string {
    const age = Math.max(0, Math.floor((now - timestamp) / 1000))
    if (age < 60) {
        return 'active just now'
    }
    if (age < 3600) {
        return `active ${Math.floor(age / 60)} min ago`
    }
    if (age < 86400) {
        return `active ${Math.floor(age / 3600)} h ago`
    }
    return `active ${Math.floor(age / 86400)} d ago`
}

export function describeTmuxSession (session: TmuxSessionInfo): string {
    const windows = session.windows === 1 ? '1 window' : `${session.windows} windows`
    return `${windows}, ${session.attachedClients > 0 ? 'attached' : 'detached'}`
}
