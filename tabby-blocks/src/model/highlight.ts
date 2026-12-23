/**
 * Finds the parts of an output line that are worth a colour: levels, times, JSON keys and values,
 * addresses, statuses. Works on one line at a time and never changes the text.
 *
 * Every expression is bounded, because the line comes from whatever program is running.
 */

export type TokenKind = 'error'|'warning'|'success'|'info'|'dim'|'key'|'string'|'number'|'literal'|'link'|'heading'

export interface Token {
    start: number
    end: number
    kind: TokenKind
}

export interface HighlightedLine {
    tokens: Token[]
    /** The whole line reports a problem */
    level: 'error'|'warning'|null
}

/** Longer lines are coloured up to here only */
export const MAX_HIGHLIGHT_LENGTH = 2000
const MAX_TOKENS = 80

const LEVELS: Record<string, TokenKind> = {}
for (const [kind, words] of Object.entries({
    error: 'error err fatal critical crit panic emerg emergency alert severe failed failure unreachable',
    warning: 'warning warn deprecated',
    success: 'success succeeded passed pass ok',
    info: 'info information notice',
    dim: 'debug trace verbose dbug vrb dbg',
})) {
    for (const word of words.split(' ')) {
        LEVELS[word] = kind as TokenKind
    }
}
Object.assign(LEVELS, { inf: 'info', wrn: 'warning', fail: 'error', ftl: 'error' })

const LEVEL_WORDS = 'EMERGENCY|EMERG|UNREACHABLE|CRITICAL|CRIT|FATAL|FTL|PANIC|ALERT|SEVERE|ERROR|ERR|FAILED|FAILURE|FAIL|WARNING|WARN|WRN|DEPRECATED|SUCCESS|SUCCEEDED|PASSED|PASS|OK|INFORMATION|INFO|INF|NOTICE|DEBUG|DBG|TRACE|VERBOSE|VRB'

/** In order of precedence: the first expression that matches at a place wins */
const RULES: { name: string, source: string }[] = [
    { name: 'link', source: String.raw`\bhttps?:\/\/[^\s"'<>)\]}]{1,500}` },
    // 2026-12-22T14:00:50.123Z, 2026/12/22 14:00:50, [22/Dec/2026:14:00:50 +0000], Dec 22 14:00:50, 14:00:50,123
    { name: 'time', source: String.raw`\b\d{4}[-/]\d\d[-/]\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:[.,]\d{1,9})?)?(?: ?(?:Z|UTC|[+-]\d\d:?\d\d))?)?(?![\w-])` },
    { name: 'time', source: String.raw`\b\d\d\/[A-Z][a-z]{2}\/\d{4}:\d\d:\d\d:\d\d(?: [+-]\d{4})?` },
    { name: 'time', source: String.raw`\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d\d:\d\d(?::\d\d)?\b` },
    { name: 'time', source: String.raw`(?<![\w:.])\d\d:\d\d:\d\d(?:[.,]\d{1,9})?(?![\w:])` },
    { name: 'key', source: String.raw`"(?:[^"\\]|\\.){1,200}"(?=\s{0,4}:)` },
    { name: 'string', source: String.raw`"(?:[^"\\]|\\.){0,1000}"` },
    { name: 'level', source: String.raw`(?<![\w-])(?:${LEVEL_WORDS})(?![\w-])` },
    // Lower case only where it is clearly a level: "level=error", "[error]", "error:"
    { name: 'level', source: String.raw`(?<=\b(?:level|lvl|severity)=)[A-Za-z]{2,12}\b` },
    { name: 'level', source: String.raw`(?<=\[)[A-Za-z]{2,12}(?=\])` },
    { name: 'level', source: String.raw`(?<![\w.-])(?:[Ee]rror|[Ff]atal|[Ff]ailed|[Ww]arning|warn|info|debug|fail|dbug|crit)(?=:)` },
    { name: 'bad', source: String.raw`(?<![\w-])(?:CrashLoopBackOff|ImagePullBackOff|ErrImagePull|OOMKilled|Evicted|unhealthy)(?![\w-])` },
    { name: 'good', source: String.raw`(?<![\w-])(?:Running|Completed|Succeeded|Bound|healthy)(?![\w-])` },
    { name: 'link', source: String.raw`(?<![\w-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])` },
    { name: 'link', source: String.raw`(?<![\w.])\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?:\/\d{1,2}|:\d{1,5})?(?![\w.])` },
    { name: 'key', source: String.raw`(?<![\w.-])[A-Za-z_][\w.-]{0,60}(?==[^\s=])` },
    { name: 'status', source: String.raw`(?<=" |HTTP\/[\d.]{1,3} )[1-5]\d\d(?= |$)` },
    { name: 'number', source: String.raw`(?:(?<=":)|(?<![\w.:/@#-]))-?\d{1,20}(?:\.\d{1,20})?(?:ms|us|ns|s|m|h|d|%|[KMGT]i?B?)?(?![\w:/@-]|\.\w)` },
    { name: 'literal', source: String.raw`(?<=[:=]\s{0,2})(?:true|false|null|None|nil)\b` },
    { name: 'filler', source: String.raw`(?<!\S)[*=\-_#~\u2500-\u257f]{6,}(?!\S)` },
]
const EXPRESSION = new RegExp(RULES.map(x => `(${x.source})`).join('|'), 'g')
const HEADING = /^(?:PLAY|TASK|RUNNING HANDLER|PLAY RECAP|HANDLER)\b[^*]{0,300}/
const PROBLEM = /^(?:fatal|error|failed|panic)\b\s{0,2}[:!]/i
/** A level further right is more likely part of the message */
const LEVEL_COLUMN = 120

export function levelKind (word: string): TokenKind|null {
    return Object.prototype.hasOwnProperty.call(LEVELS, word.toLowerCase()) ? LEVELS[word.toLowerCase()] : null
}

function statusKind (code: string): TokenKind {
    return code.startsWith('5') ? 'error' : code.startsWith('4') ? 'warning' : code.startsWith('2') ? 'success' : 'info'
}

export function highlightLine (fullText: string): HighlightedLine {
    const text = fullText.substring(0, MAX_HIGHLIGHT_LENGTH)
    const tokens: Token[] = []
    let level: 'error'|'warning'|null = null
    let levelSeen = false
    const sawLevel = (kind: TokenKind, column: number) => {
        // The first level is the line's own
        if (!levelSeen && column < LEVEL_COLUMN) {
            levelSeen = true
            level = kind === 'error' || kind === 'warning' ? kind : null
        }
    }

    let from = 0
    const heading = HEADING.exec(text)
    if (heading) {
        from = heading[0].trimEnd().length
        tokens.push({ start: 0, end: from, kind: 'heading' })
        levelSeen = true
    } else if (PROBLEM.test(text)) {
        sawLevel('error', 0)
    }

    let levelKey = false
    EXPRESSION.lastIndex = from
    let match = EXPRESSION.exec(text)
    while (match && tokens.length < MAX_TOKENS) {
        const value = match[0]
        const rule = RULES[match.slice(1).findIndex(x => (x as string|undefined) !== undefined)].name
        const start = match.index
        let kind: TokenKind|null = null
        if (rule === 'level') {
            kind = levelKind(value)
            if (kind) {
                sawLevel(kind, start)
            }
        } else if (rule === 'string') {
            // {"level":"error"}
            const own = levelKey ? levelKind(value.slice(1, -1)) : null
            if (own) {
                sawLevel(own, 0)
            }
            kind = own ?? 'string'
        } else if (rule === 'time' || rule === 'filler') {
            kind = 'dim'
        } else if (rule === 'status') {
            kind = statusKind(value)
        } else if (rule === 'bad') {
            kind = 'error'
        } else if (rule === 'good') {
            kind = 'success'
        } else {
            kind = rule as TokenKind
        }
        levelKey = rule === 'key' && /^"(?:@?l|level|lvl|severity|loglevel)"$/i.test(value)
        if (kind) {
            tokens.push({ start, end: start + value.length, kind })
        }
        match = EXPRESSION.exec(text)
    }
    return { tokens, level }
}
