// What may leave the screen: text for the clipboard and the prompt, and links for the browser. Pure module.

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

/** Longest text typed into a terminal */
export const MAX_PASTE_LENGTH = 4096

/**
 * The text comes from output a remote side controls, so nothing that acts instead of being typed
 * may survive: C0 and C1 controls (line breaks, ESC and with it the bracketed paste markers, the
 * 8-bit CSI), DEL, line and paragraph separators, and the bidirectional controls that can make a
 * command read differently from what it does.
 */
export function sanitizeText (text: string): string {
    return text
        .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c\ufeff]/g, '')
        .slice(0, MAX_PASTE_LENGTH)
}

/**
 * The bytes for the session: never a line break, so the shell only receives text at its prompt.
 * Wrapped in the bracketed paste markers when the program asked for them, as a paste from the
 * clipboard is in BaseTerminalTabComponent.paste().
 */
export function buildPasteInput (text: string, bracketedPaste: boolean): string {
    const data = sanitizeText(text)
    if (!data) {
        return ''
    }
    return bracketedPaste ? PASTE_START + data + PASTE_END : data
}

/**
 * The address to hand to the browser, or null. Only http and https, as for a clicked link; and
 * none with a user name in it (`https://bank.example@evil.example/`), which exists to mislead.
 */
export function openableUrl (text: string): string|null {
    if (text !== sanitizeText(text) || /\s/.test(text) || !/^https?:\/\//i.test(text)) {
        return null
    }
    let url: URL|null = null
    try {
        url = new URL(text)
    } catch {
        return null
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
        return null
    }
    return url.href
}

/** For the toast: one line, not too long */
export function preview (text: string, length = 60): string {
    const line = sanitizeText(text)
    return line.length > length ? line.slice(0, length - 1) + '…' : line
}
