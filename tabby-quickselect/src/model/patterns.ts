// The built-in things worth picking from terminal output. Pure module.
//
// Every expression here runs on untrusted text, on every start of the mode: each one is written
// so that a look-behind stops it from restarting inside a run it already failed on, and repeats
// are either bounded or end at a character they cannot contain.

export interface PatternDef {
    id: string
    name: string
    example: string
    /** All with the `g` and `d` flags */
    regexes: RegExp[]
    /** Lower wins when two matches of the same length overlap */
    priority: number
    enabledByDefault: boolean
    /** Capture group that holds the text to pick; the whole match when absent */
    group?: number
    /**
     * Last word on a candidate: the part of it to keep as `[from, to)`, or null when it is not
     * the real thing after all (an octet over 255, a "hash" that is a word).
     */
    refine?: (text: string) => [number, number]|null
}

const whole = (text: string): [number, number] => [0, text.length]

/** Sentence punctuation and closing brackets that were opened outside the match are not part of it */
export function trimTrailing (text: string, punctuation = '.,;:!?\'"'): number {
    const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' }
    let end = text.length
    for (;;) {
        const last = text[end - 1]
        if (end > 0 && punctuation.includes(last)) {
            end--
            continue
        }
        if (end > 0 && last in pairs) {
            const body = text.slice(0, end)
            const opened = body.split(pairs[last]).length - 1
            const closed = body.split(last).length - 1
            if (closed > opened) {
                end--
                continue
            }
        }
        return end
    }
}

function isIPv4 (text: string): boolean {
    const parts = text.split('.')
    return parts.length === 4 && parts.every(x => /^(?:0|[1-9]\d{0,2})$/.test(x) && Number(x) <= 255)
}

/** Address with an optional zone (`%eth0`) and prefix length (`/64`) */
export function isIPv6 (text: string): boolean {
    const match = /^([0-9a-f:.]+)(%[a-z0-9._-]{1,16})?(?:\/(\d{1,3}))?$/i.exec(text)
    if (!match || !match[1].includes(':')) {
        return false
    }
    if (match[3] && Number(match[3]) > 128) {
        return false
    }
    const halves = match[1].split('::')
    if (halves.length > 2) {
        return false
    }
    let count = 0
    let hasDigit = false
    for (const [index, half] of halves.entries()) {
        if (!half) {
            continue
        }
        const groups = half.split(':')
        for (const [groupIndex, group] of groups.entries()) {
            if (group.includes('.')) {
                // An IPv4 tail stands for the last two groups
                if (index !== halves.length - 1 || groupIndex !== groups.length - 1 || !isIPv4(group)) {
                    return false
                }
                count += 2
                hasDigit = true
            } else if (/^[0-9a-f]{1,4}$/i.test(group)) {
                count++
                hasDigit ||= /\d/.test(group)
            } else {
                return false
            }
        }
    }
    if (halves.length === 2) {
        // `a::b` in C++ or Rust and `dead::beef` look the same; only the latter is given up
        return count >= 1 && count <= 7 && (hasDigit || count >= 4)
    }
    return count === 8
}

// Letters outside ASCII are fine in a file name; box drawing, general punctuation and the private
// use area (prompt glyphs) are not, or a path would swallow the frame or the prompt around it.
const WORD = '\\w\\u00c0-\\u1fff\\u2c00-\\ud7ff\\uf900-\\uffdc'
// No `=` or `:` in a name, so `PATH=/usr/bin:/bin` and `--out=dist/app.js` give up their paths
const SEG = `[${WORD}.@%+~-]+`
const BEFORE_PATH = `(?<![${WORD}/.~@%+\\\\-])`
const UNIX_PATH = `(?:~|\\.{1,2})?(?:/${SEG})+/?`
const RELATIVE_PATH = `${SEG}(?:/${SEG})+/?`
const WIN_SEG = '[^\\\\/:*?"<>|\\s\'`]+'
const WIN_PATH = `(?<![A-Za-z0-9_])[A-Za-z]:[\\\\/](?:${WIN_SEG}[\\\\/])*(?:${WIN_SEG})?`
const UNC_PATH = `(?<![\\\\\\w])\\\\\\\\[\\w.-]+\\\\[\\w.$-]+(?:\\\\${WIN_SEG})*\\\\?`
const LINE_SUFFIX = '(?::\\d{1,7}(?::\\d{1,5})?|\\(\\d{1,7}(?:,\\s?\\d{1,5})?\\))(?![\\w]|\\.\\d)'

function refineUnixPath (text: string): [number, number]|null {
    let end = text.length
    // A full stop after a path ends the sentence, unless the path is `.` or `..` itself
    while (end > 1 && text[end - 1] === '.' && !/(?:^|\/)\.{1,2}$/.test(text.slice(0, end))) {
        end--
    }
    const path = text.slice(0, end)
    if (!/[A-Za-z\u00c0-\uffdc]/.test(path)) {
        return null
    }
    const segments = path.split('/').filter(x => x)
    if (/^(?:~|\.{1,2})?\//.test(path)) {
        // `/s` and `/b` are switches of Windows commands far more often than folders
        return segments.length > 1 || segments[0].length > 1 && path !== './' && path !== '../' ? [0, end] : null
    }
    // No leading slash: `and/or`, `TCP/IP` and `12/20/2026` are not paths
    const last = segments[segments.length - 1]
    return segments.length >= 3 || /\.[A-Za-z0-9]{1,8}$/.test(last) && !/^\d+(?:\.\d+)*$/.test(last) ? [0, end] : null
}

function refinePathWithLine (text: string): [number, number]|null {
    const match = /^(.*?)(?::\d+(?::\d+)?|\(\d+(?:,\s?\d+)?\))$/.exec(text)
    if (!match) {
        return null
    }
    const path = match[1]
    if (/^[A-Za-z]:[\\/]|^\\\\/.test(path)) {
        return whole(text)
    }
    if (path.includes('/')) {
        return refineUnixPath(path)?.[1] === path.length ? whole(text) : null
    }
    // A bare name needs an extension that starts with a letter: `main.go:12`, not `localhost:8080` or `10.0.0.1:22`
    return /[^.]\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(path) ? whole(text) : null
}

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const K8S_HASH = '[bcdfghjklmnpqrstvwxz2456789]'
const AWS_PREFIXES = [
    'tgw-attach', 'tgw-rtb', 'vpce-svc', 'eipalloc', 'eipassoc', 'rtbassoc', 'aclassoc', 'subnet', 'snap', 'fsap', 'fsmt',
    'eigw', 'vpce', 'dopt', 'ami', 'sgr', 'vpc', 'vol', 'eni', 'rtb', 'igw', 'nat', 'acl', 'pcx', 'tgw', 'cgw', 'vgw', 'vpn',
    'sg', 'lt', 'fl', 'pl', 'fs', 'i',
]

export const BUILTIN_PATTERNS: PatternDef[] = [
    {
        id: 'url',
        name: 'URLs',
        example: 'https://example.com/a?b=1, s3://bucket/key, git@github.com:user/repo.git',
        regexes: [
            /(?<![\w.+-])(?:https?|ftp|sftp|ssh|git|wss?|s3|file):\/\/[^\s<>"'`\\^{}|\u0000-\u001f\u007f-\u009f]+/dgi,
            // scp-style remote: user@host:path
            /(?<![\w.@:/-])[\w.-]+@[\w-]+(?:\.[\w-]+)*:(?:[\w.~-]+)?(?:\/[\w.~-]+)+/dg,
        ],
        priority: 10,
        enabledByDefault: true,
        refine: (text: string): [number, number]|null => {
            const end = trimTrailing(text)
            return /[\w]/.test(text.slice(text.indexOf(':') + 1, end)) ? [0, end] : null
        },
    },
    {
        id: 'arn',
        name: 'AWS ARNs',
        example: 'arn:aws:iam::123456789012:role/deploy',
        regexes: [/(?<![\w:])arn:aws(?:-cn|-us-gov|-iso|-iso-b)?:[a-z0-9-]+:[a-z0-9-]*:(?:\d{12}|aws)?:[^\s"'`<>|,;()[\]{}]+/dg],
        priority: 15,
        enabledByDefault: true,
        refine: (text: string): [number, number]|null => [0, trimTrailing(text, '.:')],
    },
    {
        id: 'email',
        name: 'Email addresses',
        example: 'ops@example.com',
        regexes: [/(?<![\w.%+-])[a-z0-9_][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}(?![\w-])/dgi],
        priority: 20,
        enabledByDefault: true,
    },
    {
        id: 'uuid',
        name: 'UUIDs',
        example: '123e4567-e89b-12d3-a456-426614174000',
        regexes: [/(?<![0-9a-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-z])/dgi],
        priority: 25,
        enabledByDefault: true,
    },
    {
        id: 'mac',
        name: 'MAC addresses',
        example: '00:1a:2b:3c:4d:5e, 00-1A-2B-3C-4D-5E, 001a.2b3c.4d5e',
        regexes: [
            /(?<![\w:-])[0-9a-f]{2}(?::[0-9a-f]{2}){5}(?![\w:-])/dgi,
            /(?<![\w:-])[0-9a-f]{2}(?:-[0-9a-f]{2}){5}(?![\w:-])/dgi,
            /(?<![\w.])[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}(?![\w.])/dgi,
        ],
        priority: 30,
        enabledByDefault: true,
    },
    {
        id: 'ipv6',
        name: 'IPv6 addresses',
        example: 'fe80::1ff:fe23:4567:890a, 2001:db8::/32',
        regexes: [/(?<![\w:.])(?=[0-9a-f]{0,4}:)[0-9a-f:]{2,45}(?:\.\d{1,3}){0,3}(?:%[a-z0-9]{1,15})?(?:\/\d{1,3})?(?![\w:])/dgi],
        priority: 35,
        enabledByDefault: true,
        refine: (text: string): [number, number]|null => {
            if (isIPv6(text)) {
                return whole(text)
            }
            // "fe80::1: unreachable"
            return text.endsWith(':') && !text.endsWith('::') && isIPv6(text.slice(0, -1)) ? [0, text.length - 1] : null
        },
    },
    {
        id: 'ipv4',
        name: 'IPv4 addresses',
        example: '10.0.0.5, 10.0.0.5:5432, 10.0.0.0/16',
        regexes: [new RegExp(`(?<![\\w.])${OCTET}(?:\\.${OCTET}){3}(?::\\d{1,5}|/\\d{1,2})?(?!\\w|\\.\\d)`, 'dg')],
        priority: 40,
        enabledByDefault: true,
        refine: (text: string): [number, number]|null => {
            const match = /^([\d.]+)(?:([:/])(\d+))?$/.exec(text)
            if (!match) {
                return null
            }
            const limit = match[2] === ':' ? 65535 : 32
            return match[2] && Number(match[3]) > limit ? [0, match[1].length] : whole(text)
        },
    },
    {
        id: 'aws-id',
        name: 'AWS resource ids',
        example: 'i-0123456789abcdef0, sg-0a1b2c3d, vpc-…, subnet-…, ami-…, vol-…',
        regexes: [new RegExp(`(?<![\\w-])(?:${AWS_PREFIXES.join('|')})-(?:[0-9a-f]{17}|[0-9a-f]{8})(?![\\w-])`, 'dg')],
        priority: 45,
        enabledByDefault: true,
    },
    {
        id: 'k8s',
        name: 'Kubernetes pod names',
        example: 'api-server-66b6c48dd5-4jw2x',
        // Only the Deployment form, whose two generated parts use an alphabet without vowels:
        // ordinary hyphenated words do not look like that
        regexes: [new RegExp(`(?<![\\w.-])[a-z0-9](?:[a-z0-9.-]{0,200}[a-z0-9])?-${K8S_HASH}{8,10}-${K8S_HASH}{5}(?![\\w-])`, 'dg')],
        priority: 50,
        enabledByDefault: true,
    },
    {
        id: 'path-line',
        name: 'File with line number',
        example: 'src/app.ts:12:5, main.go:42, C:\\src\\Program.cs(12,5)',
        regexes: [
            new RegExp(`${BEFORE_PATH}(?:${UNIX_PATH}|${RELATIVE_PATH}|${SEG})${LINE_SUFFIX}`, 'dg'),
            new RegExp(`(?:${WIN_PATH}|${UNC_PATH})${LINE_SUFFIX}`, 'dg'),
        ],
        priority: 55,
        enabledByDefault: true,
        refine: refinePathWithLine,
    },
    {
        id: 'win-path',
        name: 'Windows paths',
        example: 'C:\\Users\\me\\file.txt, C:/src/app, \\\\server\\share\\folder',
        regexes: [new RegExp(WIN_PATH, 'dg'), new RegExp(UNC_PATH, 'dg')],
        priority: 60,
        enabledByDefault: true,
        refine: (text: string): [number, number]|null => {
            const end = trimTrailing(text, '.,;:!?')
            return end > 3 ? [0, end] : null
        },
    },
    {
        id: 'path',
        name: 'Unix paths',
        example: '/var/log/syslog, ~/.ssh/config, ./run.sh, src/model/screen.ts',
        regexes: [new RegExp(`${BEFORE_PATH}(?:${UNIX_PATH}|${RELATIVE_PATH})`, 'dg')],
        priority: 65,
        enabledByDefault: true,
        refine: refineUnixPath,
    },
    {
        id: 'hash',
        name: 'Git hashes, container ids and digests',
        example: '9b0a37f, 2aca43da5e…(40), 3f4e5d6c7b8a (docker), sha256:…(64)',
        regexes: [
            /(?<![0-9a-zA-Z_])(?:sha256:)?[0-9a-f]{64}(?![0-9a-zA-Z_])/dg,
            /(?<![0-9a-zA-Z_])[0-9a-f]{7,40}(?![0-9a-zA-Z_])/dg,
        ],
        priority: 70,
        enabledByDefault: true,
        // Lower-case hex only, with a digit and a letter in it: `defaced` and `20261220` are not hashes
        refine: (text: string): [number, number]|null => /\d/.test(text.replace('sha256:', '')) && /[a-f]/.test(text.replace('sha256:', '')) ? whole(text) : null,
    },
    {
        id: 'quoted',
        name: 'Quoted strings',
        example: '"some text", \'some text\', `some text`',
        regexes: [
            /"((?:[^"\\]|\\.){1,300})"/dg,
            /(?<![\w])'((?:[^'\\]|\\.){1,300})'/dg,
            /`([^`]{1,300})`/dg,
        ],
        priority: 90,
        enabledByDefault: false,
        group: 1,
        refine: (text: string): [number, number]|null => text.trim() ? whole(text) : null,
    },
]

export const BUILTIN_PATTERN_IDS = BUILTIN_PATTERNS.map(x => x.id)
