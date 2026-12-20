// Dangerous-command patterns. Pure module.
import { CompiledPattern, boundSubject, compilePattern } from './safeRegex'

/** Most patterns read from the config */
export const MAX_PATTERNS = 200
/** A pattern that takes longer than this on one line is switched off until the list changes */
export const SLOW_PATTERN_MS = 100

// Where a command name may start: the beginning of the line or after a blank, a shell
// separator or a quote (bash -c "...", ssh host '...'), optionally with a /bin, /sbin, /usr/bin or /usr/sbin path. A blank is enough
// because the line read off the screen starts with the prompt. It also means the name is
// found as an argument ("man reboot", "echo reboot"): asking once too often is the accepted
// price, see the tests for the list of known false positives.
const CMD = '(?:^|[\\s;&|(`"\'])(?:/(?:usr/)?s?bin/)?'
// Where a word ends: a blank, the end, a separator or a closing quote
const END = '(?=$|[\\s;&|)`"\'])'
// The rest of one simple command, up to the option or word that matters
const ARGS = '(?:[^|;&]*\\s)?'
// "/", "/*", a top-level directory ("/etc", "/var/", "/var/*"), "~", ".", "..", "*" or a variable
const WIDE_TARGET = `(?:/[\\w.-]*/?\\*?|~/?\\*?|\\.{1,2}/?\\*?|\\*|"?\\$\\{?\\w+\\}?"?/?\\*?)${END}`
const HAS_RECURSIVE = '(?=[^|;&]*\\s(?:-[a-z]*r|--recursive))'
const HAS_FORCE = '(?=[^|;&]*\\s(?:-[a-z]*f|--force))'

/** Matched case-insensitively against one command line; users edit this list in the settings */
export const DEFAULT_DANGEROUS_PATTERNS: string[] = [
    // rm with both "recursive" and "force", in any spelling and order
    `${CMD}rm\\b${HAS_RECURSIVE}${HAS_FORCE}`,
    // rm -r on a wide target
    `${CMD}rm\\b${HAS_RECURSIVE}[^|;&]*\\s${WIDE_TARGET}`,
    `${CMD}(?:mkfs(?:\\.\\w+)?|wipefs)${END}`,
    `${CMD}dd\\s[^|;&]*\\bof=`,
    `${CMD}(?:shutdown|reboot|halt|poweroff)${END}`,
    `${CMD}systemctl\\s+${ARGS}(?:stop|restart|disable|mask|kill|isolate|reboot|poweroff|halt)${END}`,
    `${CMD}service\\s+\\S+\\s+(?:stop|restart)${END}`,
    `${CMD}kill\\s+${ARGS}-(?:9|KILL|SIGKILL|s\\s*(?:9|KILL|SIGKILL))${END}`,
    `${CMD}(?:killall|pkill)${END}`,
    '\\bDROP\\s+(?:DATABASE|SCHEMA|TABLE|INDEX|VIEW|USER|ROLE)\\b',
    `${CMD}TRUNCATE\\s+\\S`,
    '\\bDELETE\\s+FROM\\b(?![^;]*\\bWHERE\\b)',
    '\\bUPDATE\\s+\\S+\\s+SET\\b(?![^;]*\\bWHERE\\b)',
    '\\bFLUSH(?:ALL|DB)\\b',
    `${CMD}(?:docker|podman)\\s+${ARGS}(?:rm|rmi|kill|prune)${END}`,
    `${CMD}(?:docker|podman)[\\s-]compose\\s+${ARGS}down${END}`,
    `${CMD}kubectl\\s+${ARGS}(?:delete|drain)${END}`,
    `${CMD}helm\\s+${ARGS}(?:uninstall|delete)${END}`,
    `${CMD}(?:terraform|tofu)\\s+${ARGS}(?:destroy|apply)${END}`,
    `${CMD}git\\s+push\\s+${ARGS}(?:--force\\S*|-[a-z]*f[a-z]*)${END}`,
    `${CMD}git\\s+(?:reset\\s+${ARGS}--hard|clean\\s+${ARGS}-[a-z]*f)`,
    // chmod/chown/chgrp -R on "/" or a top-level directory
    `${CMD}(?:chmod|chown|chgrp)\\s+${ARGS}(?:-[a-z]*R[a-z]*|--recursive)\\s[^|;&]*\\s/[\\w.-]*/?\\*?${END}`,
    `${CMD}crontab\\s+${ARGS}-[a-z]*r[a-z]*${END}`,
    `${CMD}iptables\\s+${ARGS}(?:-F|--flush)${END}`,
    `${CMD}ufw\\s+(?:disable|reset)${END}`,
    // Redirecting or tee-ing into /etc, and writing onto a disk device
    '>{1,2}\\s*/etc/',
    `${CMD}tee\\s+${ARGS}/etc/`,
    '>\\s*/dev/(?:sd|hd|vd|xvd|nvme|mmcblk|disk)',
]

export interface PatternProblem {
    source: string
    error: string
}

/** Blank lines and lines starting with `#` followed by a space are for the user, not patterns */
export function isPatternLine (line: string): boolean {
    const trimmed = line.trim()
    return !!trimmed && !/^#(\s|$)/.test(trimmed)
}

/** What the config holds, as a list of strings whatever was written there */
export function sanitizePatternList (raw: unknown): string[] {
    if (!Array.isArray(raw)) {
        return []
    }
    return raw.filter((x): x is string => typeof x === 'string').map(x => x.trim()).filter(isPatternLine).slice(0, MAX_PATTERNS)
}

/**
 * The compiled list. Matching never throws and never runs a pattern against more than the
 * last MAX_SUBJECT_LENGTH characters; a pattern found slow is not run again.
 */
export class PatternSet {
    readonly problems: PatternProblem[] = []
    private patterns: CompiledPattern[] = []
    private slow = new Set<string>()

    constructor (sources: string[], private now: () => number = Date.now) {
        const seen = new Set<string>()
        for (const source of sources.slice(0, MAX_PATTERNS)) {
            if (seen.has(source)) {
                continue
            }
            seen.add(source)
            const result = compilePattern(source)
            if (result.ok) {
                this.patterns.push(result.pattern)
            } else {
                this.problems.push({ source, error: result.error })
            }
        }
    }

    get size (): number {
        return this.patterns.length
    }

    /** Patterns switched off because they were slow */
    get slowPatterns (): string[] {
        return [...this.slow]
    }

    /** The first pattern that matches `line`, or null */
    match (line: string): string|null {
        const subject = boundSubject(line)
        for (const pattern of this.patterns) {
            if (this.slow.has(pattern.source)) {
                continue
            }
            const started = this.now()
            let matched = false
            try {
                matched = pattern.regex.test(subject)
            } catch {
                matched = false
            }
            if (this.now() - started > SLOW_PATTERN_MS) {
                this.slow.add(pattern.source)
            }
            if (matched) {
                return pattern.source
            }
        }
        return null
    }
}
