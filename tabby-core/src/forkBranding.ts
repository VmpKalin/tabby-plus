// Fork: the application is Tabby Plus, but upstream's translated strings name it "Tabby".
// Editing the English strings would drop every existing translation of them, so the name is
// changed when translations are loaded instead (see LocaleService). Strings that really mean
// the upstream project, and upstream services such as Tabby Web, keep the name.

export const PRODUCT_NAME = 'Tabby Plus'

/** English source strings (translation keys) that mean upstream Tabby itself */
export const UPSTREAM_KEYS = new Set<string>([
    'Based on Tabby',
    'Changes compared to Tabby',
    'Help translate Tabby',
])

const BARE_NAME = /\bTabby\b(?![ -]?(?:Plus|Web)\b)/g

/** Returns `text` (the translation of `key`) with the product name in place of "Tabby" */
export function brandText (key: string, text: string): string {
    if (typeof text !== 'string' || UPSTREAM_KEYS.has(key) || !text.includes('Tabby')) {
        return text
    }
    return text.replace(BARE_NAME, PRODUCT_NAME)
}
