import { exitLabel, formatDuration, plainText } from './format'

export type NotifyMode = 'off'|'failures'|'all'

export const NOTIFY_MODES: NotifyMode[] = ['off', 'failures', 'all']

export function normalizeNotifyMode (value: unknown): NotifyMode {
    return NOTIFY_MODES.includes(value as NotifyMode) ? value as NotifyMode : 'off'
}

export interface FinishedCommand {
    durationMs: number|null
    exitCode: number|null
    /** Whether the shell reported the end itself (a `D` mark) */
    explicitEnd: boolean
}

export interface NotifyOptions {
    mode: NotifyMode
    thresholdSeconds: number
    /** The user is looking at the terminal: its tab is the active one and the window has focus */
    watched: boolean
}

/** Whether the end of a command is worth a desktop notification */
export function shouldNotify (command: FinishedCommand, options: NotifyOptions): boolean {
    if (options.mode === 'off' || options.watched || !command.explicitEnd || command.durationMs === null) {
        return false
    }
    if (!(command.durationMs >= options.thresholdSeconds * 1000)) {
        return false
    }
    if (options.mode === 'failures') {
        return command.exitCode !== null && command.exitCode !== 0
    }
    return true
}

export const NOTIFICATION_COMMAND_LENGTH = 80
const NOTIFICATION_TITLE_LENGTH = 100

export interface NotificationText {
    title: string
    body: string
}

/** Text of the notification. The command line is only there if the user asked for it. */
export function notificationText (input: {
    tabTitle: string
    command: string|null
    includeCommand: boolean
    exitCode: number|null
    durationMs: number
}): NotificationText {
    const status = exitLabel(input.exitCode)
    const summary = `${status[0].toUpperCase()}${status.substring(1)} after ${formatDuration(input.durationMs)}`
    const command = input.includeCommand ? plainText(input.command, NOTIFICATION_COMMAND_LENGTH) : ''
    return {
        title: plainText(input.tabTitle, NOTIFICATION_TITLE_LENGTH) || 'Terminal',
        body: command ? `${command}\n${summary}` : summary,
    }
}

/**
 * "Notify when this tab goes quiet": the fallback for terminals without shell integration.
 * Armed by the user, it waits for output and then for the output to stop.
 */
export interface QuietState {
    /** Output was seen since the watch was armed or since the last quiet period */
    active: boolean
    lastOutputAt: number
}

export type QuietVerdict = 'wait'|'notify'|'seen'

export function quietOutput (state: QuietState, now: number): void {
    state.active = true
    state.lastOutputAt = now
}

/**
 * Called on a timer. `notify`: went quiet unwatched - tell the user and disarm.
 * `seen`: went quiet while the user was looking - wait for the next burst of output.
 */
export function quietCheck (state: QuietState, now: number, quietSeconds: number, watched: boolean): QuietVerdict {
    if (!state.active || now - state.lastOutputAt < quietSeconds * 1000) {
        return 'wait'
    }
    state.active = false
    return watched ? 'seen' : 'notify'
}
