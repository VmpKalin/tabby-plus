// Labels for the matches and what a typed key does to them. Pure module.
import { Match, sortForLabels } from './matcher'

export const DEFAULT_ALPHABET = 'asdfghjklqwertyuiopzxcvbnm'

/** Lower-case letters and digits, each once; too short a result falls back to the default */
export function sanitizeAlphabet (value: unknown): string {
    const seen = new Set<string>()
    for (const char of typeof value === 'string' ? value.toLowerCase() : '') {
        if (/^[a-z0-9]$/.test(char)) {
            seen.add(char)
        }
    }
    return seen.size >= 2 ? [...seen].join('') : DEFAULT_ALPHABET
}

/**
 * `count` labels, none of which starts another, as short as they can be: while there are not
 * enough, the last of the shortest labels is traded for its extensions by every letter. The
 * first letters of the alphabet therefore stay one key long for as long as possible.
 */
export function generateLabels (count: number, alphabet: string): string[] {
    const letters = [...sanitizeAlphabet(alphabet)]
    if (count <= 0) {
        return []
    }
    const labels = letters.slice()
    let shortest = 1
    while (labels.length < count) {
        let index = -1
        for (let i = labels.length - 1; i >= 0; i--) {
            if (labels[i].length === shortest) {
                index = i
                break
            }
        }
        if (index < 0) {
            shortest++
            continue
        }
        const [prefix] = labels.splice(index, 1)
        labels.push(...letters.map(x => prefix + x))
    }
    // Shortest first, and within a length in the order of the alphabet
    const rank = (label: string) => [...label].reduce((sum, x) => sum * letters.length + letters.indexOf(x), 0)
    labels.sort((a, b) => a.length - b.length || rank(a) - rank(b))
    return labels.slice(0, count)
}

export interface LabelledMatch extends Match {
    label: string
}

/** The same text gets the same label everywhere it shows */
export function assignLabels (matches: readonly Match[], alphabet: string): LabelledMatch[] {
    const ordered = sortForLabels(matches)
    const texts: string[] = []
    const seen = new Set<string>()
    for (const match of ordered) {
        if (!seen.has(match.text)) {
            seen.add(match.text)
            texts.push(match.text)
        }
    }
    const labels = generateLabels(texts.length, alphabet)
    const byText = new Map(texts.map((text, index) => [text, labels[index]]))
    return ordered.map(match => ({ ...match, label: byText.get(match.text)! }))
}

export type KeyOutcome =
    | { kind: 'chosen', label: string }
    | { kind: 'narrowed', typed: string }
    | { kind: 'cancelled' }

/** `key` is one lower-case character, or 'Backspace' */
export function typeKey (labels: Iterable<string>, typed: string, key: string): KeyOutcome {
    if (key === 'Backspace') {
        return typed ? { kind: 'narrowed', typed: typed.slice(0, -1) } : { kind: 'cancelled' }
    }
    if (key.length !== 1) {
        return { kind: 'cancelled' }
    }
    const next = typed + key
    let narrowed = false
    for (const label of labels) {
        if (label === next) {
            return { kind: 'chosen', label }
        }
        narrowed ||= label.startsWith(next)
    }
    return narrowed ? { kind: 'narrowed', typed: next } : { kind: 'cancelled' }
}

/** The character a key stands for, whatever the keyboard layout: the typed one if it is in the alphabet, else the key's position */
export function keyToChar (key: string, code: string, alphabet: string): string|null {
    const typed = key.length === 1 ? key.toLowerCase() : ''
    if (typed && alphabet.includes(typed)) {
        return typed
    }
    const physical = /^Key([A-Z])$/.exec(code)?.[1].toLowerCase() ?? /^(?:Digit|Numpad)(\d)$/.exec(code)?.[1] ?? ''
    return physical && alphabet.includes(physical) ? physical : null
}
