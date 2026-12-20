/** Reading text and finding blocks in the terminal buffer, on the small part of xterm's API that is needed. */

export interface BufferLineLike {
    readonly isWrapped: boolean
    translateToString: (trimRight?: boolean, startColumn?: number, endColumn?: number) => string
}

export interface BufferLike {
    readonly length: number
    getLine: (y: number) => BufferLineLike|undefined
}

export interface BufferPosition {
    line: number
    column: number
}

export interface ReadResult {
    text: string
    truncated: boolean
}

/**
 * Text from `start` (inclusive) to `end` (exclusive). Rows that xterm wrapped are joined back
 * into one line; trailing blank lines are dropped. Stops after `maxLines` rows or `maxChars` characters.
 */
export function readRange (buffer: BufferLike, start: BufferPosition, end: BufferPosition, maxLines: number, maxChars: number): ReadResult {
    const firstLine = Math.max(0, start.line)
    let lastLine = Math.min(end.line, buffer.length - 1)
    let endColumn: number|undefined = end.column
    if (end.line > lastLine) {
        endColumn = undefined
    } else if (end.column <= 0) {
        lastLine--
        endColumn = undefined
    }

    let truncated = false
    if (lastLine - firstLine + 1 > maxLines) {
        lastLine = firstLine + maxLines - 1
        endColumn = undefined
        truncated = true
    }

    const parts: string[] = []
    let length = 0
    for (let y = firstLine; y <= lastLine; y++) {
        const line = buffer.getLine(y)
        if (!line) {
            break
        }
        // A row that continues on the next one keeps its trailing spaces: they are part of the text
        const continues = y < lastLine && !!buffer.getLine(y + 1)?.isWrapped
        const text = line.translateToString(
            !continues,
            y === firstLine && y === start.line ? Math.max(0, start.column) : 0,
            y === lastLine ? endColumn : undefined,
        )
        if (y > firstLine) {
            parts.push(line.isWrapped ? '' : '\n')
        }
        parts.push(text)
        length += text.length + 1
        if (length > maxChars) {
            truncated = true
            break
        }
    }
    let text = parts.join('').replace(/[\s\n]+$/, '')
    if (text.length > maxChars) {
        text = text.substring(0, maxChars)
    }
    return { text, truncated }
}

/**
 * Index of the block to jump to from `fromLine`, in a list of prompt lines sorted top to bottom.
 * Returns -1 if there is no prompt in that direction.
 */
export function jumpTarget (promptLines: number[], fromLine: number, direction: 'previous'|'next'): number {
    if (direction === 'previous') {
        for (let i = promptLines.length - 1; i >= 0; i--) {
            if (promptLines[i] < fromLine) {
                return i
            }
        }
        return -1
    }
    return promptLines.findIndex(line => line > fromLine)
}

/** Index of the block that `line` belongs to: the last prompt at or above it, else the first one below. */
export function blockAtLine (promptLines: number[], line: number): number {
    let found = -1
    for (let i = 0; i < promptLines.length; i++) {
        if (promptLines[i] <= line) {
            found = i
        } else {
            break
        }
    }
    if (found === -1 && promptLines.length) {
        return 0
    }
    return found
}
