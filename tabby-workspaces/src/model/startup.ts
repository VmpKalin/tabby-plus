/**
 * When a workspace's start-up command may be typed into a pane, as plain logic.
 * Pure: no Angular or tabby-* imports.
 */

/** How long to wait for a started pane's shell (connection, 2FA…) before giving up on its command */
export const COMMAND_TIMEOUT = 120000

/** How long to wait for a pane that has not started at all, i.e. has never been shown */
export const NOT_STARTED_TIMEOUT = 300000

/** A shell is considered ready for input once its output has been quiet for this long */
export const PROMPT_QUIET_TIME = 400

/** …or, if it prints nothing at all, this long after the session opened */
export const SILENT_SHELL_DELAY = 3000

export interface StartupWatch {
    /** When the wait began (epoch ms) */
    since: number
    /** When the pane got its session; `null` while it has none */
    startedAt: number|null
    /** Since when the session has been open; `null` while it is not */
    openSince: number|null
    /** Last output since the session opened */
    lastOutput: number|null
    /** The user has typed into the pane */
    userInput: boolean
}

/**
 * - `wait`: look again later
 * - `type`: the shell looks ready, send the command
 * - `user-input`: the user got there first; typing a command into the middle of theirs would run both mangled
 * - `expired`: the pane never became ready in time; typing later would land in whatever is running by then
 */
// eslint-disable-next-line @typescript-eslint/no-type-alias
export type StartupDecision = 'wait'|'type'|'user-input'|'expired'

export function decideStartup (watch: StartupWatch, now: number): StartupDecision {
    if (watch.userInput) {
        return 'user-input'
    }
    if (watch.startedAt === null) {
        return now - watch.since > NOT_STARTED_TIMEOUT ? 'expired' : 'wait'
    }
    if (now - watch.startedAt > COMMAND_TIMEOUT) {
        return 'expired'
    }
    if (watch.openSince === null) {
        return 'wait'
    }
    const ready = watch.lastOutput !== null
        ? now - watch.lastOutput >= PROMPT_QUIET_TIME
        : now - watch.openSince >= SILENT_SHELL_DELAY
    return ready ? 'type' : 'wait'
}

// What the terminal itself sends in answer to a program's query: cursor position and status
// reports, device attributes, mode and window reports, colour (OSC) and DCS replies, focus events
// eslint-disable-next-line no-control-regex
const TERMINAL_REPLIES = /^(?:\x1b\[[?>=]?[\d;]*\$?[cRnty]|\x1b\[\?[\d;]*u|\x1b\[[IO]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/

/**
 * Whether data arriving from the terminal as input was typed by the user. A shell that asks
 * the terminal for the cursor position at start-up gets its answer through the same channel,
 * and that must not count as the user having typed.
 */
export function isUserInput (data: string): boolean {
    return data.length > 0 && !TERMINAL_REPLIES.test(data)
}

/** One line for a notification: long commands are cut, line breaks made visible */
export function commandForDisplay (command: string, limit = 200): string {
    const line = command.trim().replace(/\s*[\r\n]+\s*/g, ' ⏎ ')
    return line.length > limit ? line.slice(0, limit - 1) + '…' : line
}
