/**
 * Carrying over what another terminal has on screen (its scrolling buffer) into the imported tab.
 * Pure logic; the script is run by the service.
 */

/** Applications whose scrolling buffer can be read, by platform */
export function supportsScrollback (hostApp: string, platform: string = process.platform): boolean {
    return platform === 'darwin' && hostApp === 'Terminal'
}

/**
 * AppleScript for `osascript -e <script> <tty device>`: prints the whole scrolling buffer of the
 * Terminal tab on that device. The device is an argument, never part of the script text.
 */
export const TERMINAL_HISTORY_SCRIPT = `on run argv
    set target to item 1 of argv
    tell application "Terminal"
        repeat with w in windows
            repeat with t in tabs of w
                if tty of t is target then return history of t
            end repeat
        end repeat
    end tell
    return ""
end run`

/** `ttys004` → `/dev/ttys004`, the form Terminal reports */
export function ttyDevice (tty: string): string {
    return tty.startsWith('/dev/') ? tty : `/dev/${tty}`
}

/** True when macOS refused the script because the user has not allowed controlling the application */
export function isAutomationDenied (message: string): boolean {
    return /-1743|not authori[sz]ed to send Apple events/i.test(message)
}

export interface ScrollbackOptions {
    /** Only this many lines from the end are kept */
    maxLines: number
    /** Line printed under the imported text */
    footer: string
}

/**
 * Turns the buffer text into bytes for the new tab's screen: the last `maxLines` lines, dimmed, then a
 * separator. Control characters are removed, so text from the other terminal can never act as an
 * escape sequence here; it is display only and is not sent to the shell.
 */
export function renderScrollback (text: string, options: ScrollbackOptions): string {
    let lines = text.replace(/\r\n?/g, '\n').split('\n')
        // eslint-disable-next-line no-control-regex
        .map(line => line.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').replace(/\s+$/, ''))
    while (lines.length && !lines[lines.length - 1]) {
        lines.pop()
    }
    while (lines.length && !lines[0]) {
        lines.shift()
    }
    if (!lines.length) {
        return ''
    }
    if (lines.length > options.maxLines) {
        lines = lines.slice(lines.length - options.maxLines)
    }
    // eslint-disable-next-line no-control-regex
    const footer = options.footer.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    return `\x1b[2m${lines.join('\r\n')}\x1b[0m\r\n\x1b[2;3m── ${footer} ──\x1b[0m\r\n`
}
