/**
 * What kind of output a command printed, from its command line and a bounded sample of the output.
 * Conservative on purpose: a wrong label is worse than none, so each kind needs clear evidence.
 */
import { looksLikeDiff } from './diff'
import { findStatusLine } from './http'
import { parseJsonLines, scanJson, startsLikeJson } from './json'
import { logEvidence } from './log'
import { Delimited, parseAlignedTable, parseDelimitedFile, parsePipeTable } from './table'

export type OutputType = 'markdown'|'json'|'diff'|'http'|'log'|'table'|'error'|'plain'

/** The types that get a label and a band, in the order the viewer offers them */
export const LABELLED_TYPES: Exclude<OutputType, 'plain'>[] = ['markdown', 'json', 'diff', 'table', 'http', 'log', 'error']

export const TYPE_LABELS: Record<OutputType, string> = {
    markdown: 'MD',
    json: 'JSON',
    diff: 'DIFF',
    http: 'HTTP',
    log: 'LOG',
    table: 'TABLE',
    error: 'ERR',
    plain: '',
}

export const TYPE_NAMES: Record<OutputType, string> = {
    markdown: 'Markdown',
    json: 'JSON',
    diff: 'Diff',
    http: 'HTTP',
    log: 'Log',
    table: 'Table',
    error: 'Error',
    plain: 'Plain text',
}

/** Title of the viewer tab: only the type. Titles end up on disk, so nothing of the block goes in. */
export function viewerTitle (type: OutputType): string {
    return `Output: ${TYPE_NAMES[type]}`
}

/** Fixed colours, apart from the status colours (green, red, yellow, grey), readable on dark and light */
export const TYPE_COLORS: Record<OutputType, string> = {
    markdown: '#a371f7',
    json: '#1fb5c4',
    diff: '#e8853d',
    http: '#4493f8',
    log: '#a8865f',
    table: '#2f9e8f',
    error: '#e5539a',
    plain: 'transparent',
}

/** How much output is looked at */
export const SAMPLE_LINES = 200
export const SAMPLE_CHARS = 64 * 1024
/** Each line is cut to this before any pattern runs */
const MAX_LINE = 4096

export interface Classification {
    /** From the command line, confirmed by a light look at the output. 'plain' = known not to be structured. */
    hint: OutputType|null
    /** From the output alone */
    content: OutputType|null
    /** The command failed and the output looks like an error message or a stack trace */
    error: boolean
    /** A hint that names a delimited file (`cat x.csv`): tells the table parser how to read it */
    delimited?: Delimited
}

export interface TypeSettings {
    detectByContent: boolean
    /** A type set to false is never shown */
    enabled: Partial<Record<OutputType, boolean>>
}

export const NO_CLASSIFICATION: Classification = { hint: null, content: null, error: false }

/**
 * The type to show. A command hint wins over the content. `error` only fills in for output that
 * has no other type: a failed `curl -i` is still best read as HTTP, a failed `git diff` as a diff,
 * and the red status mark already says that the command failed.
 */
export function effectiveType (c: Classification, settings: TypeSettings): OutputType {
    let type: OutputType|null = c.hint === 'plain' ? null : c.hint ?? (settings.detectByContent ? c.content : null)
    if (type && settings.enabled[type] === false) {
        type = null
    }
    if (!type && c.error && settings.detectByContent && settings.enabled.error !== false) {
        return 'error'
    }
    return type ?? 'plain'
}

// The command line

const PREFIX_COMMANDS = new Set(['sudo', 'doas', 'time', 'command', 'builtin', 'exec', 'nohup', 'env', 'noglob', 'nice', 'caffeinate', 'stdbuf', 'unbuffer'])
/** Options of the prefix commands above that take a value */
const PREFIX_OPTIONS_WITH_VALUE = new Set(['-u', '-g', '-n', '-C', '-o', '-e', '-i', '-p', '-U'])

function commandName (word: string): string {
    let name = word.replace(/^.*[/\\]/, '').toLowerCase()
    if (name.endsWith('.exe')) {
        name = name.substring(0, name.length - 4)
    }
    return name
}

function stripPrefixes (words: string[]): string[] {
    let i = 0
    while (i < words.length) {
        const word = words[i]
        if (/^[A-Za-z_][\w]*=/.test(word)) {
            i++
            continue
        }
        if (PREFIX_COMMANDS.has(commandName(word))) {
            i++
            while (i < words.length && words[i].startsWith('-')) {
                if (PREFIX_OPTIONS_WITH_VALUE.has(words[i])) {
                    i++
                }
                i++
            }
            continue
        }
        break
    }
    return words.slice(i)
}

/**
 * Words of the commands in a pipeline, quotes removed and redirections dropped, or null for a
 * command list (`a; b`, `a && b`) whose output comes from several commands.
 */
export function pipelineWords (command: string): string[][]|null {
    const text = command.substring(0, 4096)
    const segments: string[][] = [[]]
    let word = ''
    let inWord = false
    let skipNext = false
    const endWord = () => {
        if (inWord) {
            if (skipNext) {
                skipNext = false
            } else {
                segments[segments.length - 1].push(word)
            }
        }
        word = ''
        inWord = false
    }
    let i = 0
    while (i < text.length) {
        const c = text[i]
        if (c === '\\' && i + 1 < text.length) {
            word += text[i + 1]
            inWord = true
            i += 2
            continue
        }
        if (c === '\'' || c === '"') {
            const close = text.indexOf(c, i + 1)
            const end = close === -1 ? text.length : close
            word += text.substring(i + 1, end)
            inWord = true
            i = end + 1
            continue
        }
        if (c === ' ' || c === '\t') {
            endWord()
            i++
            continue
        }
        if (c === ';' || c === '\n' || c === '&' && text[i + 1] === '&' || c === '|' && text[i + 1] === '|') {
            return null
        }
        if (c === '&' && text[i + 1] !== '>') {
            // A background job
            return null
        }
        if (c === '|') {
            endWord()
            segments.push([])
            i++
            continue
        }
        if (c === '>' || c === '<' || c === '&') {
            // A redirection: `2>&1`, `> out`, `&> log`, `< in`. A file descriptor number before it goes too.
            if (/^\d+$/.test(word)) {
                word = ''
                inWord = false
            } else {
                endWord()
            }
            let j = i
            while (j < text.length && '<>&|'.includes(text[j])) {
                j++
            }
            const operator = text.substring(i, j)
            if (/^\d/.test(text[j] ?? '') && operator.endsWith('&')) {
                // `2>&1`: the descriptor is part of the operator
                while (j < text.length && /\d|-/.test(text[j])) {
                    j++
                }
            } else {
                // The file name is the next word
                skipNext = true
            }
            i = j
            continue
        }
        word += c
        inWord = true
        i++
    }
    endWord()
    return segments.map(stripPrefixes)
}

/** Commands that show a file: cat, bat, less, head, tail and the Windows ones */
const FILE_VIEWERS = new Set(['cat', 'bat', 'batcat', 'less', 'more', 'head', 'tail', 'type', 'gc', 'get-content', 'nl'])
/** Commands that pass their input on unchanged at the end of a pipeline */
const PASS_THROUGH = new Set(['cat', 'less', 'more', 'tee', 'bat', 'batcat', 'head', 'tail'])

const EXTENSION_TYPES: [RegExp, OutputType][] = [
    [/\.(md|markdown|mdown|mkd|mkdn)$/i, 'markdown'],
    [/\.(json|jsonl|ndjson|geojson)$/i, 'json'],
    [/\.(diff|patch)$/i, 'diff'],
    [/\.(csv|tsv)$/i, 'table'],
    [/\.log(\.\d+)?$/i, 'log'],
]

/** Commands whose output is known to be text without a structure worth a label */
const PLAIN_COMMANDS = new Set(['ls', 'll', 'la', 'l', 'dir', 'exa', 'eza', 'lsd', 'tree', 'top', 'htop', 'btop', 'man', 'help', 'history', 'printenv', 'set', 'export', 'alias', 'which', 'whereis', 'pwd', 'cd', 'clear', 'vim', 'nvim', 'vi', 'nano', 'emacs'])

const SHORT_FLAGS = (word: string) => /^-[A-Za-z]/.test(word) && !word.startsWith('--')

/** Short flags in a cluster like `-sSLi`, stopping at the first letter that takes a value */
function shortFlags (words: string[], takesValue: string): Set<string> {
    const flags = new Set<string>()
    for (const word of words) {
        if (!SHORT_FLAGS(word)) {
            continue
        }
        for (const c of word.substring(1)) {
            flags.add(c)
            if (takesValue.includes(c)) {
                break
            }
        }
    }
    return flags
}

function hasLong (words: string[], ...names: string[]): boolean {
    return words.some(x => names.some(name => x === name || x.startsWith(`${name}=`)))
}

/** `-o json`, `-ojson`, `--output json`, `--output=json` */
function outputFormat (words: string[]): string|null {
    for (let i = 0; i < words.length; i++) {
        const word = words[i]
        if (word === '-o' || word === '--output') {
            return words[i + 1] ?? null
        }
        if (word.startsWith('--output=')) {
            return word.substring(9)
        }
        if (word.startsWith('-o') && word.length > 2) {
            return word.substring(2)
        }
    }
    return null
}

/** Arguments that are not options; the value after an option is not told apart, so file names are matched by extension */
function fileArguments (words: string[]): string[] {
    return words.slice(1).filter(x => !x.startsWith('-') && !x.startsWith('+'))
}

/** The type a file viewer's output has, from the names of the files */
function fileViewerHint (words: string[]): OutputType|null {
    const files = fileArguments(words).filter(x => /\.[A-Za-z]{1,10}(\.\d+)?$/.test(x))
    if (!files.length) {
        return null
    }
    let found: OutputType|null = null
    for (const file of files) {
        const type = EXTENSION_TYPES.find(([pattern]) => pattern.test(file))?.[1] ?? null
        if (!type || found && type !== found) {
            return null
        }
        found = type
    }
    return found
}

/** git's own options before the subcommand */
function gitSubcommand (words: string[]): { name: string, args: string[] }|null {
    let i = 1
    while (i < words.length && words[i].startsWith('-')) {
        if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(words[i])) {
            i++
        }
        i++
    }
    return i < words.length ? { name: words[i], args: words.slice(i + 1) } : null
}

/** What one command's words say about its output */
function hintFor (words: string[]): { type: OutputType, delimited?: Delimited }|null {
    if (!words.length) {
        return null
    }
    const name = commandName(words[0])
    const args = words.slice(1)

    if (FILE_VIEWERS.has(name)) {
        const type = fileViewerHint(words)
        if (type) {
            const tsv = fileArguments(words).every(x => !/\.csv$/i.test(x))
            return type === 'table' ? { type, delimited: tsv ? 'tsv' : 'csv' } : { type }
        }
        return null
    }
    if (PLAIN_COMMANDS.has(name)) {
        return { type: 'plain' }
    }
    switch (name) {
        case 'git': {
            const sub = gitSubcommand(words)
            if (!sub) {
                return null
            }
            const flags = shortFlags(sub.args, 'CcSGLnO')
            switch (sub.name) {
                case 'diff':
                    return { type: 'diff' }
                case 'show':
                    return hasLong(sub.args, '--stat', '--name-only', '--name-status', '--no-patch') || flags.has('s') ? null : { type: 'diff' }
                case 'log':
                case 'whatchanged':
                    return flags.has('p') || flags.has('u') || hasLong(sub.args, '--patch') ? { type: 'diff' } : { type: 'plain' }
                case 'stash':
                    return sub.args[0] === 'show' && (sub.args.includes('-p') || sub.args.includes('--patch')) ? { type: 'diff' } : null
                case 'format-patch':
                    return sub.args.includes('--stdout') ? { type: 'diff' } : null
                case 'status':
                case 'branch':
                case 'remote':
                case 'tag':
                    return { type: 'plain' }
            }
            return null
        }
        case 'hg':
        case 'svn':
            return args[0] === 'diff' ? { type: 'diff' } : null
        case 'diff':
        case 'colordiff': {
            const flags = shortFlags(args, 'UCFILSWX')
            return flags.has('u') || flags.has('U') || hasLong(args, '--unified') ? { type: 'diff' } : null
        }
        case 'curl': {
            const flags = shortFlags(args, 'ADEHKMQTXYbcdeoruwxyFzm')
            const dumpsHeaders = args.some((x, i) => (x === '-D' || x === '--dump-header') && (args[i + 1] === '-' || args[i + 1] === '/dev/stdout'))
            return flags.has('i') || flags.has('I') || flags.has('v') || dumpsHeaders || hasLong(args, '--include', '--head', '--verbose', '--show-headers')
                ? { type: 'http' }
                : null
        }
        case 'http':
        case 'https':
        case 'xh':
        case 'xhs':
            // HTTPie and xh print the status line and headers before the body in a terminal
            return hasLong(args, '--body') || shortFlags(args, '').has('b') ? null : { type: 'http' }
        case 'wget': {
            const flags = shortFlags(args, 'OoaPedtTwQ')
            return flags.has('S') || hasLong(args, '--server-response') ? { type: 'http' } : null
        }
        case 'jq':
        case 'gojq':
        case 'jaq': {
            const flags = shortFlags(args, 'f')
            const raw = flags.has('r') || flags.has('j') || hasLong(args, '--raw-output', '--join-output', '--raw-output0')
            return raw ? null : { type: 'json' }
        }
        case 'kubectl':
        case 'oc': {
            const format = outputFormat(args)
            if (format === 'json') {
                return { type: 'json' }
            }
            if (args[0] === 'logs') {
                return { type: 'log' }
            }
            if ((args[0] === 'get' || args[0] === 'top') && (format === null || format === 'wide')) {
                return { type: 'table' }
            }
            return null
        }
        case 'docker':
        case 'podman':
        case 'nerdctl': {
            const sub = args.filter(x => !x.startsWith('-'))
            const json = outputFormat(args) === 'json' || args.some(x => x === '--format' || x.startsWith('--format='))
            if (sub[0] === 'inspect' || sub[1] === 'inspect') {
                return json || !args.some(x => x === '--format' || x === '-f' || x.startsWith('--format=')) ? { type: 'json' } : null
            }
            if (sub[0] === 'logs' || sub[0] === 'compose' && sub[1] === 'logs') {
                return { type: 'log' }
            }
            if (json) {
                return null
            }
            const tables = [['ps'], ['images'], ['container', 'ls'], ['image', 'ls'], ['volume', 'ls'], ['network', 'ls'], ['service', 'ls'], ['node', 'ls'], ['stack', 'ls'], ['compose', 'ps'], ['compose', 'ls'], ['container', 'ps']]
            return tables.some(x => x.every((w, i) => sub[i] === w)) ? { type: 'table' } : null
        }
        case 'docker-compose':
            return args[0] === 'logs' ? { type: 'log' } : args[0] === 'ps' ? { type: 'table' } : null
        case 'journalctl': {
            const format = outputFormat(args)
            return format?.startsWith('json') ? { type: 'json' } : format && format !== 'short' && !format.startsWith('short-') ? null : { type: 'log' }
        }
        case 'gh':
            return args[0] === 'api' ? { type: 'json' } : null
        case 'psql':
            return args.some(x => x === '-c' || x.startsWith('--command')) ? { type: 'table' } : null
        case 'mysql':
        case 'mariadb':
            return args.some(x => x === '-e' || x.startsWith('--execute')) ? { type: 'table' } : null
    }
    return null
}

/** The hint of a whole command line: the last command of a pipeline that is not just passing output on */
export function commandHint (command: string): { type: OutputType, delimited?: Delimited }|null {
    const segments = pipelineWords(command)
    if (!segments) {
        return null
    }
    for (let i = segments.length - 1; i >= 0; i--) {
        const words = segments[i]
        if (!words.length) {
            return null
        }
        const name = commandName(words[0])
        const own = hintFor(words)
        if (own) {
            return own
        }
        // `git diff | less`, `kubectl get pods | cat`: the viewer at the end changes nothing
        const passing = PASS_THROUGH.has(name) && i > 0 && !fileArguments(words).some(x => /\.\w+$/.test(x))
        if (!passing) {
            return null
        }
    }
    return null
}

// The content

/** Lines of a sample, each cut to a bounded length */
export function sampleLines (text: string): string[] {
    const lines = text.substring(0, SAMPLE_CHARS).split('\n', SAMPLE_LINES)
    return lines.map(x => x.length > MAX_LINE ? x.substring(0, MAX_LINE) : x)
}

/** A gutter of line numbers as `bat` draws it: then this is not raw Markdown */
function hasLineNumberGutter (lines: string[]): boolean {
    const nonBlank = lines.filter(x => x.trim())
    const numbered = nonBlank.filter(x => /^\s*\d+\s+[│|]/.test(x)).length
    return nonBlank.length > 0 && numbered >= nonBlank.length * 0.5
}

/**
 * Markdown with enough evidence: a heading of two or more `#`, a setext heading or a code fence, and
 * at least three kinds of Markdown in all, and nothing that says it is a script or YAML instead.
 */
export function looksLikeMarkdown (lines: string[]): boolean {
    const nonBlank = lines.filter(x => x.trim())
    if (nonBlank.length < 3 || nonBlank[0].startsWith('#!')) {
        return false
    }
    let strongHeading = false
    let fence = 0
    const kinds = new Set<string>()
    let keyValue = 0
    let code = 0
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (/^#{2,6} \S/.test(line) || /^# [A-Z0-9]/.test(line) && (i === 0 || !lines[i - 1].trim())) {
            kinds.add('heading')
            if (/^#{2,6} /.test(line) || i === 0) {
                strongHeading = true
            }
        } else if (/^(=+|-+)\s*$/.test(line) && line.trim().length >= 3 && i > 0 && /\w/.test(lines[i - 1]) && !/^\s*[-*+] /.test(lines[i - 1])) {
            kinds.add('heading')
            strongHeading = true
        }
        if (/^\s{0,3}(```|~~~)/.test(line)) {
            fence++
            kinds.add('fence')
        }
        if (/^\s{0,3}([-*+]|\d{1,3}[.)]) \S/.test(line)) {
            kinds.add('list')
        }
        if (/\[[^\]\n]{1,200}\]\([^)\s]{1,500}\)/.test(line)) {
            kinds.add('link')
        }
        if (/(\*\*|__)\S[^*_]{0,200}\S?\1/.test(line) || /`[^`\n]{1,200}`/.test(line)) {
            kinds.add('emphasis')
        }
        if (/^\s{0,3}> /.test(line)) {
            kinds.add('quote')
        }
        if (/^\s*\|?\s*:?-{3,}:?\s*\|/.test(line)) {
            kinds.add('table')
        }
        if (/^\s*[\w.-]{1,64}:(\s|$)/.test(line) && !/^\s*(https?|ftp):/.test(line)) {
            keyValue++
        }
        if (/[;{}]\s*$/.test(line)) {
            code++
        }
    }
    const outsideFences = nonBlank.length
    return (strongHeading || fence >= 2) &&
        kinds.size >= 3 &&
        keyValue < outsideFences * 0.3 &&
        code < outsideFences * 0.2
}

/** JSON: a whole object or array, the valid start of a large one, or JSON lines */
export function looksLikeJson (text: string, complete: boolean): boolean {
    if (!startsLikeJson(text)) {
        return false
    }
    const trimmed = text.trim()
    const scan = scanJson(trimmed)
    if (scan.complete) {
        return true
    }
    // The first 64 KB of a larger document: valid as far as it goes, and not tiny
    if (scan.valid && !complete && trimmed.length >= 64) {
        return true
    }
    return !!parseJsonLines(trimmed.split('\n').slice(0, complete ? undefined : -1).join('\n'))
}

/** A failed command's output that reads like an error: messages, stack traces, compiler errors */
const ERROR_LINE = /\b(error|errors|fatal|exception|traceback|panic|panicked|failed|failure|cannot|can't|could not|couldn't|unable to|denied|refused|not found|no such file|segmentation fault|aborted|invalid|unknown|undefined)\b/i
const STACK_FRAME = /^\s+at\s+\S|^\s*File "[^"]{1,500}", line \d+|^\s+\d+:\s+0x[0-9a-f]+/

export function isErrorLine (line: string): boolean {
    const text = line.substring(0, MAX_LINE)
    return ERROR_LINE.test(text) || STACK_FRAME.test(text)
}

export function looksLikeError (lines: string[]): boolean {
    return lines.some(isErrorLine)
}

/** Light checks that a hint's type fits what came out */
function confirms (type: OutputType, lines: string[], text: string, delimited: Delimited|undefined): boolean {
    switch (type) {
        case 'markdown':
            return !hasLineNumberGutter(lines)
        case 'json':
            return startsLikeJson(text)
        case 'diff':
            return looksLikeDiff(lines)
        case 'http':
            return findStatusLine(lines) !== -1
        case 'table':
            if (delimited) {
                return !!parseDelimitedFile(text, delimited)
            }
            return !!(parsePipeTable(lines) ?? parseAlignedTable(lines, { trusted: true }))
        case 'log': {
            const evidence = logEvidence(lines)
            return evidence.count > 0 && evidence.share >= 0.3
        }
        default:
            return true
    }
}

function sniff (lines: string[], text: string, complete: boolean): OutputType|null {
    if (findStatusLine(lines, 60) !== -1) {
        return 'http'
    }
    if (looksLikeDiff(lines)) {
        return 'diff'
    }
    if (looksLikeJson(text, complete)) {
        return 'json'
    }
    const nonBlank = lines.filter(x => x.trim()).length
    const pipe = parsePipeTable(lines)
    // The table must be most of the output, not one table in a document
    if (pipe && pipe.endLine - pipe.startLine >= 3 && pipe.endLine - pipe.startLine >= nonBlank * 0.6) {
        return 'table'
    }
    if (looksLikeMarkdown(lines)) {
        return 'markdown'
    }
    const aligned = parseAlignedTable(lines)
    if (aligned && aligned.rows.length >= 2 && aligned.endLine - aligned.startLine >= nonBlank * 0.8) {
        return 'table'
    }
    const log = logEvidence(lines)
    if (log.count >= 3 && log.share >= 0.6) {
        return 'log'
    }
    return null
}

/**
 * Classifies a block. `sample` is the start of the output as plain text (wrapped rows joined),
 * at most SAMPLE_LINES lines and SAMPLE_CHARS characters; `complete` says whether it is all of it.
 */
export function classifyOutput (command: string, sample: string, complete: boolean, exitCode: number|null): Classification {
    const text = sample.length > SAMPLE_CHARS ? sample.substring(0, SAMPLE_CHARS) : sample
    if (!text.trim()) {
        return NO_CLASSIFICATION
    }
    const lines = sampleLines(text)
    const sampled = complete && text.length === sample.length && lines.length < SAMPLE_LINES
    const failed = exitCode !== null && exitCode !== 0
    const error = failed && looksLikeError(lines)

    const hinted = commandHint(command)
    let hint: OutputType|null = null
    if (hinted) {
        hint = hinted.type === 'plain' || confirms(hinted.type, lines, text, hinted.delimited) ? hinted.type : null
    }
    const content = hint === 'plain' ? null : sniff(lines, text, sampled)
    return { hint, content, error, ...hinted?.delimited && hint === 'table' ? { delimited: hinted.delimited } : {} }
}
