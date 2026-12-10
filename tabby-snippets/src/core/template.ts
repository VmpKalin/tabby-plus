// Snippet variable syntax: tokeniser, variable extraction and rendering.
// Pure module (no Angular / tabby-* imports) so it can be unit-tested; the syntax itself is
// documented for users in the plugin README - keep the two in step.

export const BUILTIN_VARIABLES = ['host', 'user', 'cwd', 'clipboard'] as const

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type BuiltinVariable = typeof BUILTIN_VARIABLES[number]

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type VariableKind = 'text'|'choice'|'secret'|'builtin'

export interface VariableSpec {
    /** Lookup key for values. Built-ins keep their `@` prefix (`@host`) so they can't clash with user names */
    name: string
    kind: VariableKind
    defaultValue?: string
    choices?: string[]
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type TemplateErrorCode = 'empty'|'unterminated'|'malformed'|'unknown-builtin'|'secret-default'|'builtin-choices'|'conflict'|'no-choices'

export interface TemplateError {
    code: TemplateErrorCode
    message: string
    /** Offsets into the source text */
    start: number
    end: number
    raw: string
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type TemplateToken =
    { type: 'text', value: string } |
    { type: 'variable', name: string, start: number, end: number }

export interface ParsedTemplate {
    tokens: TemplateToken[]
    /** In order of first appearance, one entry per name */
    variables: VariableSpec[]
    errors: TemplateError[]
}

export class TemplateSyntaxError extends Error {
    constructor (public errors: TemplateError[]) {
        super(errors.map(x => x.message).join('\n'))
        this.name = 'TemplateSyntaxError'
    }
}

export class MissingValuesError extends Error {
    constructor (public names: string[]) {
        super(`No value for ${names.map(x => `{{${x}}}`).join(', ')}`)
        this.name = 'MissingValuesError'
    }
}

export const SECRET_MASK = '••••••••'

const OPEN = '{{'
const CLOSE = '}}'

// A placeholder has to start with a letter, `_`, `@` or `!`. Everything else after `{{` is left
// alone, which is what keeps Go templates (`{{.Names}}`, `{{ .ID }}`, `{{"x"}}`, `{{- .x }}`),
// used all the time with docker and kubectl, working without any escaping.
const PLACEHOLDER_START = /^[\p{L}_@!]/u
const PLACEHOLDER_BODY = /^\s*(!)?(@)?([\p{L}_][\p{L}\p{N}_-]*)\s*(?:([:|])(.*))?$/u

interface Occurrence {
    name: string
    secret: boolean
    builtin: boolean
    defaultValue?: string
    choices?: string[]
    start: number
    end: number
    raw: string
}

function unique (items: string[]): string[] {
    return items.filter((x, i) => items.indexOf(x) === i)
}

function parseBody (body: string, start: number, end: number, raw: string): Occurrence|TemplateError {
    const error = (code: TemplateErrorCode, message: string): TemplateError => ({ code, message, start, end, raw })
    const literalHint = `To keep it as literal text, write \\${raw}`

    const match = body.includes(OPEN) || /[\r\n]/.test(body) ? null : PLACEHOLDER_BODY.exec(body)
    if (!match) {
        return error('malformed', `${raw} is not a valid placeholder: a name may contain letters, digits, "_" and "-" only. ${literalHint}`)
    }
    const [, secretFlag, builtinFlag, name, separator, rest] = match as (string|undefined)[]
    const occurrence: Occurrence = {
        name: builtinFlag ? `@${name}` : name!,
        secret: !!secretFlag,
        builtin: !!builtinFlag,
        start,
        end,
        raw,
    }

    if (separator === ':') {
        occurrence.defaultValue = rest!.trim()
    }
    if (separator === '|') {
        occurrence.choices = unique(rest!.split('|').map(x => x.trim()))
        if (occurrence.choices.every(x => !x)) {
            return error('no-choices', `${raw} has an empty choice list`)
        }
    }

    if (occurrence.builtin) {
        if (occurrence.secret) {
            return error('malformed', `${raw}: a built-in variable can't be marked secret`)
        }
        if (!(BUILTIN_VARIABLES as readonly string[]).includes(name!)) {
            return error('unknown-builtin', `${raw}: unknown built-in variable. Available: ${BUILTIN_VARIABLES.map(x => `@${x}`).join(', ')}`)
        }
        if (occurrence.choices) {
            return error('builtin-choices', `${raw}: a built-in variable can have a default (@${name}:value) but not a choice list`)
        }
    }
    if (occurrence.secret && (occurrence.defaultValue !== undefined || occurrence.choices)) {
        // A default would sit in the plain-text config, which is exactly what `!` is there to prevent
        return error('secret-default', `${raw}: a secret variable can't have a default or a choice list`)
    }
    return occurrence
}

function sameSpec (a: Occurrence, b: Occurrence): boolean {
    return a.defaultValue === b.defaultValue && JSON.stringify(a.choices) === JSON.stringify(b.choices)
}

function isBare (x: Occurrence): boolean {
    return x.defaultValue === undefined && !x.choices
}

function collectVariables (occurrences: Occurrence[], errors: TemplateError[]): VariableSpec[] {
    const byName = new Map<string, Occurrence[]>()
    for (const occurrence of occurrences) {
        byName.set(occurrence.name, [...byName.get(occurrence.name) ?? [], occurrence])
    }

    const variables: VariableSpec[] = []
    for (const [name, all] of byName) {
        // `{{port:22}} ... {{port}}`: the bare repeats take the one definition
        const defining = all.find(x => !isBare(x))
        const clash = defining ? all.find(x => !isBare(x) && !sameSpec(x, defining)) : undefined
        if (clash) {
            errors.push({
                code: 'conflict',
                message: `{{${name}}} is given two different defaults or choice lists (${defining!.raw} and ${clash.raw})`,
                start: clash.start,
                end: clash.end,
                raw: clash.raw,
            })
        }
        // Secret wins: `{{!token}} ... {{token}}` must never turn the value into a remembered text field
        const secret = all.some(x => x.secret)
        if (secret && defining) {
            errors.push({
                code: 'secret-default',
                message: `{{${name}}} is secret elsewhere in this snippet, so ${defining.raw} can't give it a default or a choice list`,
                start: defining.start,
                end: defining.end,
                raw: defining.raw,
            })
        }

        const spec: VariableSpec = { name, kind: 'text' }
        if (all[0].builtin) {
            spec.kind = 'builtin'
        } else if (secret) {
            spec.kind = 'secret'
        } else if (defining?.choices) {
            spec.kind = 'choice'
        }
        if (!secret && defining?.defaultValue !== undefined) {
            spec.defaultValue = defining.defaultValue
        }
        if (!secret && defining?.choices) {
            spec.choices = defining.choices
        }
        variables.push(spec)
    }
    return variables
}

export function parseTemplate (text: string): ParsedTemplate {
    const tokens: TemplateToken[] = []
    const errors: TemplateError[] = []
    const occurrences: Occurrence[] = []
    let literal = ''
    let i = 0

    const flush = () => {
        if (literal) {
            tokens.push({ type: 'text', value: literal })
            literal = ''
        }
    }

    while (i < text.length) {
        if (text[i] === '\\') {
            let run = 1
            while (text[i + run] === '\\') {
                run++
            }
            if (!text.startsWith(OPEN, i + run)) {
                // Backslashes mean nothing anywhere else: Windows paths and shell escapes pass through
                literal += text.slice(i, i + run)
                i += run
                continue
            }
            // Directly in front of `{{`, `\\` is one backslash and a single `\` escapes the braces
            literal += '\\'.repeat(Math.floor(run / 2))
            i += run
            if (run % 2) {
                literal += OPEN
                i += OPEN.length
            }
            continue
        }

        if (!text.startsWith(OPEN, i)) {
            literal += text[i]
            i++
            continue
        }

        const afterOpen = text.slice(i + OPEN.length)
        const lead = afterOpen.trimStart()
        if (lead.startsWith(CLOSE)) {
            const end = text.indexOf(CLOSE, i) + CLOSE.length
            const raw = text.slice(i, end)
            errors.push({ code: 'empty', message: `${raw} has no variable name. To keep it as literal text, write \\${raw}`, start: i, end, raw })
            literal += raw
            i = end
            continue
        }
        if (!PLACEHOLDER_START.test(lead)) {
            literal += OPEN
            i += OPEN.length
            continue
        }

        const close = text.indexOf(CLOSE, i + OPEN.length)
        if (close === -1) {
            const raw = text.slice(i)
            errors.push({ code: 'unterminated', message: `${raw.slice(0, 40)} is missing its closing }}. To keep {{ as literal text, write \\{{`, start: i, end: text.length, raw })
            literal += raw
            i = text.length
            continue
        }

        const end = close + CLOSE.length
        const raw = text.slice(i, end)
        const parsed = parseBody(text.slice(i + OPEN.length, close), i, end, raw)
        if ('code' in parsed) {
            errors.push(parsed)
            literal += raw
        } else {
            flush()
            occurrences.push(parsed)
            tokens.push({ type: 'variable', name: parsed.name, start: i, end })
        }
        i = end
    }
    flush()

    const variables = collectVariables(occurrences, errors)
    errors.sort((a, b) => a.start - b.start)
    return { tokens, variables, errors }
}

/**
 * Substitutes the values as they are - no shell quoting, the snippet author decides whether
 * a placeholder sits inside quotes. Refuses to produce a command with a hole in it.
 */
export function renderTemplate (template: ParsedTemplate, values: Record<string, string|undefined>): string {
    if (template.errors.length) {
        throw new TemplateSyntaxError(template.errors)
    }
    const missing = template.variables.map(x => x.name).filter(x => typeof values[x] !== 'string')
    if (missing.length) {
        throw new MissingValuesError(missing)
    }
    return template.tokens.map(token => token.type === 'text' ? token.value : values[token.name]!).join('')
}

/**
 * What the command would look like right now, safe to put on screen: never throws,
 * shows `‹name›` for values not given yet and a fixed-length mask for secrets
 * (fixed so the preview doesn't give away the length either).
 */
export function renderPreview (template: ParsedTemplate, values: Record<string, string|undefined>): string {
    const kinds = new Map(template.variables.map(x => [x.name, x.kind]))
    return template.tokens.map(token => {
        if (token.type === 'text') {
            return token.value
        }
        const value = values[token.name]
        if (kinds.get(token.name) === 'secret') {
            return value ? SECRET_MASK : `‹${token.name}›`
        }
        return typeof value === 'string' ? value : `‹${token.name}›`
    }).join('')
}

export interface VariablePlan {
    /** Starting values for every variable that has one */
    values: Record<string, string>
    /** Variables the user has to be asked about, in template order */
    prompt: VariableSpec[]
}

/**
 * Decides what to ask. Built-ins that the focused tab could answer are filled in silently;
 * one that it couldn't (no remote cwd reporting, empty clipboard...) falls back to its default
 * and, failing that, is asked for like any other variable.
 */
export function planVariables (
    variables: VariableSpec[],
    builtins: Partial<Record<string, string|null>>,
    remembered: Record<string, string|undefined> = {},
): VariablePlan {
    const values: Record<string, string> = {}
    const prompt: VariableSpec[] = []
    for (const variable of variables) {
        if (variable.kind === 'builtin') {
            const fromTab = builtins[variable.name]
            // An empty answer (nothing on the clipboard) counts as no answer
            const resolved = fromTab ? fromTab : variable.defaultValue
            if (resolved) {
                values[variable.name] = resolved
            } else {
                values[variable.name] = ''
                prompt.push(variable)
            }
            continue
        }
        prompt.push(variable)
        const last = remembered[variable.name]
        if (variable.kind === 'secret') {
            values[variable.name] = ''
        } else if (variable.kind === 'choice') {
            values[variable.name] = typeof last === 'string' && variable.choices!.includes(last) ? last : variable.choices![0]
        } else {
            values[variable.name] = typeof last === 'string' ? last : variable.defaultValue ?? ''
        }
    }
    return { values, prompt }
}

/** The subset of values that may be kept for next time: no secrets, nothing taken from the tab */
export function rememberableValues (variables: VariableSpec[], values: Record<string, string|undefined>): Record<string, string> {
    const result: Record<string, string> = {}
    for (const variable of variables) {
        const value = values[variable.name]
        if ((variable.kind === 'text' || variable.kind === 'choice') && typeof value === 'string') {
            result[variable.name] = value
        }
    }
    return result
}
