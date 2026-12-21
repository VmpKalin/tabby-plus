/** Log lines: timestamps and levels. Every pattern is anchored or bounded and runs on lines cut to a fixed length. */

export type LogLevel = 'trace'|'debug'|'info'|'warn'|'error'|'fatal'

export const LOG_LEVELS: LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal']

/** Only the start of a line is looked at */
const HEAD = 160

/** `service-1  | ` as docker compose and stern put it in front of each line */
const SOURCE_PREFIX = /^[\w.@/-]{1,64}\s{1,32}\|\s/

const TIMESTAMPS = [
    // 2024-01-02T10:00:00.123Z, 2024-01-02 10:00, [2024/01/02 10:00:00]
    /^\[?\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/,
    // syslog and journalctl: Dec 21 10:00:00
    /^\[?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d{2}:\d{2}:\d{2}/,
    // a time of day alone: 10:00:00, 10:00:00.123
    /^\[?\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?=[\s\]|,-])/,
    // klog: I1221 10:00:00.000000
    /^[IWEF]\d{4} \d{2}:\d{2}:\d{2}/,
    // common and combined log format: host ident user [10/Oct/2000:13:55:36 -0700]
    /^\S{1,255} \S{1,64} \S{1,64} \[\d{2}\/\w{3}\/\d{4}:\d{2}:\d{2}:\d{2}/,
]

const LEVEL_WORD = /(?:^|[\s[(|:<])(TRACE|DEBUG|DBG|INFO|INF|NOTICE|WARN|WARNING|WRN|ERROR|ERR|CRIT|CRITICAL|FATAL|FTL|PANIC|SEVERE)(?=$|[\s\]):|>,-])/
const LEVEL_KEY = /\blevel["']?\s*[=:]\s*["']?(trace|debug|info|notice|warn|warning|error|err|crit|critical|fatal|panic)\b/i
const LEVEL_BRACKETED = /\[(trace|debug|info|notice|warn|warning|error|err|crit|critical|fatal|panic)\]/i
const KLOG = /^([IWEF])\d{4} \d{2}:\d{2}:\d{2}/

const LEVEL_NAMES: Record<string, LogLevel> = {
    trace: 'trace',
    debug: 'debug',
    dbg: 'debug',
    info: 'info',
    inf: 'info',
    notice: 'info',
    warn: 'warn',
    warning: 'warn',
    wrn: 'warn',
    error: 'error',
    err: 'error',
    severe: 'error',
    crit: 'fatal',
    critical: 'fatal',
    fatal: 'fatal',
    ftl: 'fatal',
    panic: 'fatal',
}

const KLOG_LEVELS: Record<string, LogLevel> = { I: 'info', W: 'warn', E: 'error', F: 'fatal' }

function head (line: string): string {
    const start = line.substring(0, HEAD)
    const prefix = SOURCE_PREFIX.exec(start)
    return prefix ? start.substring(prefix[0].length) : start
}

export function hasTimestamp (line: string): boolean {
    const text = head(line)
    return TIMESTAMPS.some(x => x.test(text))
}

/**
 * The level of a log line: an upper-case level word near the start (`INFO`, `[WARN]`, `level=error`,
 * klog's `E1221`), or null. Lower-case words in running text (`error: ...` of a compiler) don't count
 * unless they are in brackets or a `level=` field.
 */
export function logLevel (line: string): LogLevel|null {
    const text = head(line)
    const klog = KLOG.exec(text)
    if (klog) {
        return KLOG_LEVELS[klog[1]]
    }
    const window = text.substring(0, 80)
    const match = LEVEL_WORD.exec(window) ?? LEVEL_BRACKETED.exec(window) ?? LEVEL_KEY.exec(text)
    return match ? LEVEL_NAMES[match[1].toLowerCase()] ?? null : null
}

export function isLogLine (line: string): boolean {
    return hasTimestamp(line) || logLevel(line) !== null
}

/** Share of the non-blank lines that look like log lines, and how many there are */
export function logEvidence (lines: string[]): { share: number, count: number } {
    let count = 0
    let matching = 0
    for (const line of lines) {
        if (!line.trim()) {
            continue
        }
        count++
        if (isLogLine(line)) {
            matching++
        }
    }
    return { share: count ? matching / count : 0, count }
}
