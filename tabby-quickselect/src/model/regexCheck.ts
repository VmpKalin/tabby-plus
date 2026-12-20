// A conservative look at a user's regular expression before it is run on terminal output.
// Pure module.
//
// JavaScript cannot interrupt a regular expression once it runs, so the time budget of the scan
// only works between two matches. What must not get through is an expression that can take
// exponential or high-polynomial time on one line. This check refuses the shapes that can:
//
//  - back-references;
//  - inside a repeat without limit, any choice that the next character does not settle: another
//    repeat or an optional part that could also stop here (`(a+)+`, `(a?a)+`), alternatives
//    that can start with the same character (`(a|ab)+`);
//  - more than one repeat without limit whose end the next character does not decide
//    (`.*a.*b`: each of them multiplies the work by the length of the line);
//  - counted and optional parts that multiply to too many ways to match.
//
// It refuses some harmless expressions too. That is the intended side to err on: the line
// length cap and the time budget remain, but they are the second line of defence.

export const MAX_REGEX_LENGTH = 300
/** A counted repeat above this is treated as one without limit */
const BOUNDED_LIMIT = 64
const MAX_WAYS = 5000
const MAX_UNBOUNDED = 8

/** ASCII characters by code, and one bucket (128) for everything else */
// eslint-disable-next-line @typescript-eslint/no-type-alias
type CharSet = Uint8Array
const OTHER = 128

type Node =
    | { type: 'char', set: CharSet }
    | { type: 'empty' }
    | { type: 'seq', items: Node[] }
    | { type: 'alt', options: Node[] }
    | { type: 'look', body: Node }
    | { type: 'repeat', body: Node, min: number, max: number }

export class RegexCheckError extends Error { }

function emptySet (): CharSet {
    return new Uint8Array(OTHER + 1)
}

function setOf (test: (code: number) => boolean, other: boolean): CharSet {
    const set = emptySet()
    for (let i = 0; i < OTHER; i++) {
        set[i] = test(i) ? 1 : 0
    }
    set[OTHER] = other ? 1 : 0
    return set
}

function union (a: CharSet, b: CharSet): CharSet {
    const set = emptySet()
    for (let i = 0; i <= OTHER; i++) {
        set[i] = a[i] | b[i]
    }
    return set
}

function intersects (a: CharSet, b: CharSet): boolean {
    for (let i = 0; i <= OTHER; i++) {
        if (a[i] & b[i]) {
            return true
        }
    }
    return false
}

function negate (a: CharSet): CharSet {
    return setOf(code => !a[code], !a[OTHER])
}

const isDigit = (code: number) => code >= 48 && code <= 57
const isWord = (code: number) => isDigit(code) || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95
const isSpace = (code: number) => code === 32 || code >= 9 && code <= 13

function classEscape (char: string): CharSet|null {
    switch (char) {
        case 'd': return setOf(isDigit, false)
        case 'D': return setOf(code => !isDigit(code), true)
        // With the `i` flag \w also takes two letters outside ASCII
        case 'w': return setOf(isWord, true)
        case 'W': return setOf(code => !isWord(code), true)
        case 's': return setOf(isSpace, true)
        case 'S': return setOf(code => !isSpace(code), true)
        default: return null
    }
}

class Parser {
    private pos = 0
    unbounded = 0

    constructor (private source: string, private ignoreCase: boolean) { }

    parse (): Node {
        const node = this.alternation()
        if (this.pos < this.source.length) {
            throw new RegexCheckError('Unmatched ")"')
        }
        return node
    }

    private peek (): string {
        return this.source[this.pos] ?? ''
    }

    private eat (text: string): boolean {
        if (this.source.startsWith(text, this.pos)) {
            this.pos += text.length
            return true
        }
        return false
    }

    private alternation (): Node {
        const options = [this.sequence()]
        while (this.eat('|')) {
            options.push(this.sequence())
        }
        return options.length === 1 ? options[0] : { type: 'alt', options }
    }

    private sequence (): Node {
        const items: Node[] = []
        while (this.pos < this.source.length && this.peek() !== '|' && this.peek() !== ')') {
            items.push(this.quantified())
        }
        return { type: 'seq', items }
    }

    private quantified (): Node {
        let node = this.atom()
        for (;;) {
            const range = this.quantifier()
            if (!range) {
                return node
            }
            // A lazy repeat backtracks just as much
            this.eat('?')
            const [min, max] = range
            if (max > BOUNDED_LIMIT) {
                this.unbounded++
            }
            node = { type: 'repeat', body: node, min, max: max > BOUNDED_LIMIT ? Infinity : max }
        }
    }

    private quantifier (): [number, number]|null {
        if (this.eat('*')) {
            return [0, Infinity]
        }
        if (this.eat('+')) {
            return [1, Infinity]
        }
        if (this.eat('?')) {
            return [0, 1]
        }
        const match = /^\{(\d{1,6})(?:(,)(\d{1,6})?)?\}/.exec(this.source.slice(this.pos, this.pos + 20))
        if (!match) {
            return null
        }
        this.pos += match[0].length
        const min = Number(match[1])
        const max = match[2] ? match[3] ? Number(match[3]) : Infinity : min
        if (max < min) {
            throw new RegexCheckError('A repeat count is out of order')
        }
        return [min, max]
    }

    private atom (): Node {
        const char = this.source[this.pos++]
        switch (char) {
            case '(': return this.group()
            case '[': return { type: 'char', set: this.charClass() }
            case '.': return { type: 'char', set: setOf(() => true, true) }
            case '^':
            case '$':
                return { type: 'empty' }
            case '\\': return this.escape()
            case '*':
            case '+':
            case '?':
                throw new RegexCheckError('Nothing to repeat')
            default: return { type: 'char', set: this.literal(char) }
        }
    }

    private group (): Node {
        let look = false
        if (this.eat('?')) {
            if (this.eat('=') || this.eat('!') || this.eat('<=') || this.eat('<!')) {
                look = true
            } else if (this.eat('<')) {
                const end = this.source.indexOf('>', this.pos)
                if (end < 0) {
                    throw new RegexCheckError('Unfinished group name')
                }
                this.pos = end + 1
            } else if (!this.eat(':')) {
                throw new RegexCheckError('This kind of group is not supported')
            }
        }
        const body = this.alternation()
        if (!this.eat(')')) {
            throw new RegexCheckError('Missing ")"')
        }
        return look ? { type: 'look', body } : body
    }

    private literal (char: string): CharSet {
        const code = char.charCodeAt(0)
        if (code >= OTHER) {
            return setOf(() => false, true)
        }
        const lower = char.toLowerCase().charCodeAt(0)
        const upper = char.toUpperCase().charCodeAt(0)
        return setOf(x => x === code || this.ignoreCase && (x === lower || x === upper), false)
    }

    /** After a backslash, outside a class */
    private escape (): Node {
        if (this.pos >= this.source.length) {
            throw new RegexCheckError('A backslash at the end')
        }
        const char = this.source[this.pos++]
        if (/[1-9]/.test(char) || char === 'k') {
            throw new RegexCheckError('Back-references are not supported')
        }
        if (char === 'b' || char === 'B') {
            return { type: 'empty' }
        }
        return { type: 'char', set: this.escapedSet(char) }
    }

    private escapedSet (char: string): CharSet {
        const set = classEscape(char)
        if (set) {
            return set
        }
        if (char === 'p' || char === 'P') {
            // Unicode property: not worked out, taken as "anything"
            if (this.eat('{')) {
                const end = this.source.indexOf('}', this.pos)
                this.pos = end < 0 ? this.source.length : end + 1
            }
            return setOf(() => true, true)
        }
        const code = this.escapedCode(char)
        return code >= OTHER ? setOf(() => false, true) : this.literal(String.fromCharCode(code))
    }

    private escapedCode (char: string): number {
        const hex = (length: number): number|null => {
            const digits = this.source.slice(this.pos, this.pos + length)
            if (digits.length === length && /^[0-9a-fA-F]+$/.test(digits)) {
                this.pos += length
                return parseInt(digits, 16)
            }
            return null
        }
        switch (char) {
            case 'n': return 10
            case 'r': return 13
            case 't': return 9
            case 'f': return 12
            case 'v': return 11
            case '0': return 0
            case 'x': return hex(2) ?? 120
            case 'u': return hex(4) ?? 117
            case 'c': {
                const letter = this.source[this.pos] ?? ''
                if (/[A-Za-z]/.test(letter)) {
                    this.pos++
                    return letter.charCodeAt(0) % 32
                }
                return 99
            }
            default: return char.charCodeAt(0)
        }
    }

    private charClass (): CharSet {
        const negated = this.eat('^')
        let set = emptySet()
        for (;;) {
            if (this.pos >= this.source.length) {
                throw new RegexCheckError('Missing "]"')
            }
            if (this.eat(']')) {
                break
            }
            const from = this.classMember()
            if (from instanceof Uint8Array) {
                set = union(set, from)
                continue
            }
            if (this.peek() === '-' && this.source[this.pos + 1] !== ']' && this.pos + 1 < this.source.length) {
                this.pos++
                const to = this.classMember()
                if (to instanceof Uint8Array) {
                    set = union(union(set, this.codeSet(from)), union(to, this.literal('-')))
                    continue
                }
                if (to < from) {
                    throw new RegexCheckError('A character range is out of order')
                }
                set = union(set, setOf(code => this.inRange(code, from, to), to >= OTHER))
                continue
            }
            set = union(set, this.codeSet(from))
        }
        return negated ? negate(set) : set
    }

    private inRange (code: number, from: number, to: number): boolean {
        if (code >= from && code <= to) {
            return true
        }
        if (!this.ignoreCase) {
            return false
        }
        const char = String.fromCharCode(code)
        const lower = char.toLowerCase().charCodeAt(0)
        const upper = char.toUpperCase().charCodeAt(0)
        return lower >= from && lower <= to || upper >= from && upper <= to
    }

    private codeSet (code: number): CharSet {
        return code >= OTHER ? setOf(() => false, true) : this.literal(String.fromCharCode(code))
    }

    /** One member of a class: a set (for \d and the like) or a character code */
    private classMember (): CharSet|number {
        const char = this.source[this.pos++]
        if (char !== '\\') {
            return char.charCodeAt(0)
        }
        if (this.pos >= this.source.length) {
            throw new RegexCheckError('A backslash at the end')
        }
        const escaped = this.source[this.pos++]
        if (escaped === 'b') {
            return 8
        }
        if (classEscape(escaped) !== null || escaped === 'p' || escaped === 'P') {
            return this.escapedSet(escaped)
        }
        return this.escapedCode(escaped)
    }
}

function nullable (node: Node): boolean {
    switch (node.type) {
        case 'char': return false
        case 'empty':
        case 'look':
            return true
        case 'seq': return node.items.every(nullable)
        case 'alt': return node.options.some(nullable)
        case 'repeat': return node.min === 0 || nullable(node.body)
    }
}

const ANY = setOf(() => true, true)

/**
 * The characters a match of `node` can start with. An assertion (^, $, \b, a look-around) takes
 * no character but can still fail on any, so it counts as "anything".
 */
function first (node: Node): CharSet {
    switch (node.type) {
        case 'char': return node.set
        case 'empty':
        case 'look':
            return ANY
        case 'seq': {
            let set = emptySet()
            for (const item of node.items) {
                set = union(set, first(item))
                if (!nullable(item)) {
                    break
                }
            }
            return set
        }
        case 'alt': return node.options.map(first).reduce(union, emptySet())
        case 'repeat': return first(node.body)
    }
}

interface Context {
    /** Inside a repeat without limit: a choice the next character does not settle is exponential here */
    repeated: boolean
    /** How often the enclosing counted repeats run */
    weight: number
    findings: { loose: number }
}

const cap = (value: number) => Math.min(value, MAX_WAYS * MAX_WAYS)

const LOOPED = 'inside a repeat without limit (*, + or {n,}) there is'
const FOREVER = 'it can take forever on a long line'

/**
 * `follow` is what can come right after `node`. A repeat whose body can start with one of those
 * characters, or alternatives that can start with the same one, leave a choice that only trying
 * settles. Returns an upper estimate of the number of ways to make the counted choices.
 */
function analyze (node: Node, follow: CharSet, context: Context): number {
    switch (node.type) {
        case 'char':
        case 'empty':
            return 1
        case 'look': return analyze(node.body, emptySet(), context)
        case 'seq': {
            let product = 1
            node.items.forEach((item, index) => {
                let next = emptySet()
                let open = true
                for (const later of node.items.slice(index + 1)) {
                    next = union(next, first(later))
                    if (!nullable(later)) {
                        open = false
                        break
                    }
                }
                product = cap(product * analyze(item, open ? union(next, follow) : next, context))
            })
            return product
        }
        case 'alt': {
            let seen = emptySet()
            let distinct = true
            for (const option of node.options) {
                const set = first(option)
                distinct &&= !nullable(option) && !intersects(seen, set)
                seen = union(seen, set)
            }
            if (!distinct && context.repeated) {
                throw new RegexCheckError(`${LOOPED} a choice between alternatives that can start with the same character: ${FOREVER}`)
            }
            const each = node.options.map(option => analyze(option, follow, context))
            return distinct ? Math.max(...each) : cap(each.reduce((sum, x) => sum + x, 0))
        }
        case 'repeat': {
            const loose = intersects(first(node.body), follow)
            if (node.max === Infinity) {
                if (nullable(node.body)) {
                    throw new RegexCheckError(`A repeat without limit around something that can match nothing: ${FOREVER}`)
                }
                if (loose) {
                    if (context.repeated) {
                        throw new RegexCheckError(`${LOOPED} another one that the next character does not end, as in "(a+)+": ${FOREVER}`)
                    }
                    context.findings.loose += context.weight
                }
                analyze(node.body, union(first(node.body), follow), { ...context, repeated: true })
                return 1
            }
            const inner = analyze(
                node.body,
                node.max > 1 ? union(first(node.body), follow) : follow,
                { ...context, weight: Math.min(context.weight * Math.max(1, node.max), MAX_WAYS) },
            )
            let choices = 1
            if (node.min !== node.max && loose) {
                if (context.repeated) {
                    throw new RegexCheckError(`${LOOPED} an optional or counted part that the next character does not end, as in "(a?a)+": ${FOREVER}`)
                }
                choices = node.max - node.min + 1
            }
            return cap(choices * cap(Math.pow(inner, node.max)))
        }
    }
}

/** Throws RegexCheckError with a reason a user can act on */
export function checkRegexSafety (source: string, ignoreCase = false): void {
    if (!source.trim()) {
        throw new RegexCheckError('The expression is empty')
    }
    if (source.length > MAX_REGEX_LENGTH) {
        throw new RegexCheckError(`The expression is longer than ${MAX_REGEX_LENGTH} characters`)
    }
    const parser = new Parser(source, ignoreCase)
    const tree = parser.parse()
    if (parser.unbounded > MAX_UNBOUNDED) {
        throw new RegexCheckError(`More than ${MAX_UNBOUNDED} repeats without limit`)
    }
    const findings = { loose: 0 }
    const count = analyze(tree, emptySet(), { repeated: false, weight: 1, findings })
    if (findings.loose > 1) {
        throw new RegexCheckError('More than one repeat without limit that the next character does not end, as in ".*a.*b": use character classes that leave out what follows, such as [^,]+ before a comma')
    }
    if (count > MAX_WAYS) {
        throw new RegexCheckError('Too many optional or counted parts that can match the same text')
    }
    if (nullable(tree)) {
        throw new RegexCheckError('The expression can match nothing')
    }
}

/**
 * Compiles a user's expression for the scan, with the `g` and `d` flags. Throws RegexCheckError
 * when it is not valid or not safe.
 */
export function compileUserRegex (source: string, ignoreCase = false): RegExp {
    let regex: RegExp|null = null
    try {
        regex = new RegExp(source, ignoreCase ? 'dgi' : 'dg')
    } catch (error) {
        throw new RegexCheckError(error instanceof Error ? error.message.replace(/^Invalid regular expression: /, '') : 'Not a valid regular expression')
    }
    checkRegexSafety(source, ignoreCase)
    return regex
}
