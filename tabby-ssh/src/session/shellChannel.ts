import type { Channel } from 'russh'

export const DEFAULT_SSH_TERMINAL_TYPE = 'xterm-256color'
export const DEFAULT_TMUX_SESSION_NAME = 'main'

export interface SSHShellChannelOptions {
    x11: boolean
    term: string | null | undefined
    /** Run this on the PTY instead of the login shell (exec request, nothing is typed) */
    remoteCommand?: string
}

interface SSHShellProfile {
    options: {
        x11: boolean
        term?: string | null
        tmuxSession?: string | null
    }
}

interface Subscribable<T> {
    subscribe: (next: (value: T) => void) => { unsubscribe: () => void }
}

export interface SSHExecChannelLike {
    data$: Subscribable<Uint8Array>
    closed$: Subscribable<void>
    close?: () => Promise<void>
}

type SSHExecChannelOpener = (command: string) => Promise<SSHExecChannelLike>

interface SSHShellChannelOpener<T> {
    openShellChannel: (options: SSHShellChannelOptions) => Promise<T>
    openExecChannel?: SSHExecChannelOpener
}

export function resolveSSHTerminalType (term: unknown): string {
    if (typeof term !== 'string') {
        return DEFAULT_SSH_TERMINAL_TYPE
    }
    return term.trim() || DEFAULT_SSH_TERMINAL_TYPE
}

export function requestShellPTY (channel: Pick<Channel, 'requestPTY'>, options: Pick<SSHShellChannelOptions, 'term'>): Promise<void> {
    return channel.requestPTY(resolveSSHTerminalType(options.term), {
        columns: 80,
        rows: 24,
        pixHeight: 0,
        pixWidth: 0,
    })
}

/** Quotes a string as one word for a POSIX shell (the form is also valid in fish and csh) */
export function quotePosixShellArg (arg: string): string {
    return `'${arg.replace(/'/g, `'\\''`)}'`
}

/**
 * The line typed into a freshly opened remote shell to start in `dir`, or `null` for a directory
 * that must not be typed.
 *
 * The directory can come from the remote side (an OSC 1337 CurrentDir report of an earlier tab).
 * Quoting covers the shell's own syntax, but the line goes through the remote terminal first,
 * where a control character acts before the shell sees it (^C drops the line, a newline ends
 * it), so what follows would run as a command of its own.
 */
export function buildInitialDirectoryCommand (dir: unknown): string | null {
    // eslint-disable-next-line no-control-regex
    if (typeof dir !== 'string' || !dir || /[\x00-\x1f\x7f]/.test(dir)) {
        return null
    }
    // The leading space keeps the command out of shell history on shells with HISTCONTROL=ignorespace
    return ` cd -- ${quotePosixShellArg(dir)}\n`
}

/**
 * Turns the profile's `tmuxSession` value into the name tmux will really use.
 *
 * - `null`/`undefined`/non-strings: tmux is off, returns `null`
 * - blank string: the option is on without a name, returns the default name
 * - `.` and `:` become `_`, exactly as tmux itself rewrites them, so that the name we
 *   remember is the name `tmux list-sessions` reports
 *
 * Throws for names tmux cannot hold as typed (control characters) or that are absurdly long.
 */
export function normalizeTmuxSessionName (name: unknown): string | null {
    if (typeof name !== 'string') {
        return null
    }
    const trimmed = name.trim()
    if (!trimmed) {
        return DEFAULT_TMUX_SESSION_NAME
    }
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(trimmed)) {
        throw new Error('session names cannot contain control characters')
    }
    if (trimmed.length > 200) {
        throw new Error('session name is too long')
    }
    return trimmed.replace(/[.:]/g, '_')
}

/**
 * Attach to the session, creating it when it does not exist yet.
 * `-u` because Tabby always speaks UTF-8 while the locale of an exec channel is usually unset,
 * which makes tmux replace every non-ASCII character with `_`.
 */
export function buildTmuxAttachCommand (sessionName: string): string {
    return `tmux -u new-session -A -s ${quotePosixShellArg(sessionName)}`
}

export const TMUX_PROBE_COMMAND = 'tmux -V'

/** `tmux -V` prints e.g. `tmux 3.3a` or `tmux next-3.5`; anything else means it did not run */
export function isTmuxVersionOutput (stdout: string): boolean {
    return /^tmux \S+[ \t]*\r?$/m.test(stdout)
}

export type TmuxAvailability = 'present' | 'missing' | 'unknown'

/**
 * Checks for tmux with a separate exec channel on the same connection.
 *
 * russh reports no exit status, so a tab that exec'ed a missing tmux would just show
 * "command not found" and die. Asking first is deterministic: the probe finishing without
 * a version line means "not installed"; a timeout or a refused channel means "cannot tell".
 */
export async function probeTmux (openExecChannel: SSHExecChannelOpener, timeoutMs = 5000): Promise<TmuxAvailability> {
    const channel = await openExecChannel(TMUX_PROBE_COMMAND).catch(() => null)
    if (!channel) {
        return 'unknown'
    }
    return new Promise<TmuxAvailability>(resolve => {
        const chunks: Uint8Array[] = []
        const subscriptions: { unsubscribe: () => void }[] = []
        let timer: ReturnType<typeof setTimeout> | null = null
        let done = false
        const finish = (result: TmuxAvailability) => {
            if (done) {
                return
            }
            done = true
            if (timer) {
                clearTimeout(timer)
            }
            // Deferred: a buffered event can end the probe while subscribe() is still running
            setTimeout(() => subscriptions.forEach(x => x.unsubscribe()))
            resolve(result)
        }
        const seen = () => isTmuxVersionOutput(Buffer.concat(chunks).toString('utf8'))
        timer = setTimeout(() => {
            channel.close?.().catch(() => null)
            finish('unknown')
        }, timeoutMs)
        subscriptions.push(channel.data$.subscribe(data => {
            chunks.push(data)
            if (seen()) {
                finish('present')
            }
        }))
        subscriptions.push(channel.closed$.subscribe(() => {
            // Output can still be in flight when the close event is delivered
            setTimeout(() => finish(seen() ? 'present' : 'missing'), 50)
        }))
    })
}

export interface TmuxShellCommand {
    /** Command to exec instead of a shell, or `null` for a normal shell */
    command: string | null
    /** One line for the user when tmux was requested but cannot be used */
    notice: string | null
}

/**
 * Decides what a shell channel should run for a profile's `tmuxSession` value.
 * A host without tmux (or an unusable name) gets a normal shell plus a notice, never a dead tab.
 */
export async function resolveTmuxShellCommand (
    tmuxSession: unknown,
    openExecChannel: SSHExecChannelOpener | null,
    timeoutMs?: number,
): Promise<TmuxShellCommand> {
    let name: string | null = null
    try {
        name = normalizeTmuxSessionName(tmuxSession)
    } catch (error) {
        return { command: null, notice: `tmux: ${(error as Error).message} - opening a normal shell instead` }
    }
    if (name === null) {
        return { command: null, notice: null }
    }
    if (openExecChannel && await probeTmux(openExecChannel, timeoutMs) === 'missing') {
        return { command: null, notice: 'tmux is not installed on this host - opening a normal shell instead' }
    }
    return { command: buildTmuxAttachCommand(name), notice: null }
}

/**
 * @param onNotice receives one line when the profile asks for tmux but a normal shell is opened instead
 */
export async function openShellChannelForProfile<T> (
    ssh: SSHShellChannelOpener<T>,
    profile: SSHShellProfile,
    onNotice?: (message: string) => void,
): Promise<T> {
    const options: SSHShellChannelOptions = {
        x11: profile.options.x11,
        term: profile.options.term,
    }
    const tmux = await resolveTmuxShellCommand(
        profile.options.tmuxSession,
        ssh.openExecChannel ? command => ssh.openExecChannel!(command) : null,
    )
    if (tmux.notice) {
        onNotice?.(tmux.notice)
    }
    if (tmux.command) {
        options.remoteCommand = tmux.command
    }
    return ssh.openShellChannel(options)
}
