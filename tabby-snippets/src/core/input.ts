// Turns a rendered snippet into the bytes fed to a terminal session. Pure module.

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

export interface TerminalInputOptions {
    /** Append Enter */
    run: boolean
    /** The terminal has bracketed paste on (program asked for it and the user hasn't disabled it) */
    bracketedPaste: boolean
}

/** Trailing line breaks never count: whether the command runs is the action's decision, not the text's */
export function trimCommand (text: string): string {
    return text.replace(/[\r\n]+$/, '')
}

export function isMultiline (text: string): boolean {
    return /[\r\n]/.test(trimCommand(text))
}

/**
 * Removes bracketed-paste markers until none is left: taking one out can join the text around it
 * into a new one (`ESC[20` + `ESC[201~` + `1~`), so a single pass is not enough.
 */
export function stripPasteMarkers (text: string): string {
    let previous = text
    do {
        previous = text
        text = text.split(PASTE_END).join('').split(PASTE_START).join('')
    } while (text !== previous)
    return text
}

/**
 * Same treatment a clipboard paste gets in BaseTerminalTabComponent.paste(): line breaks become
 * CR and the text is wrapped in bracketed-paste markers when the terminal has the mode on, so
 * a multi-line snippet lands at the prompt as one block instead of running line by line.
 */
export function buildTerminalInput (text: string, options: TerminalInputOptions): string {
    let data = trimCommand(text).replace(/\r\n|\n/g, '\r')
    if (!data) {
        return ''
    }
    if (options.bracketedPaste) {
        // An end marker inside the text would close the paste early and let the rest through as typed keys
        data = PASTE_START + stripPasteMarkers(data) + PASTE_END
    }
    return options.run ? data + '\r' : data
}
