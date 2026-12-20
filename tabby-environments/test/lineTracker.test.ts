import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EMPTY_LINE, LineState, MAX_LINE_LENGTH, UNKNOWN_LINE, analyzeChunk, applyToken, tokenizeInput } from '../src/model/lineTracker.ts'

const ESC = '\x1b'

/** Types the chunks one after another, as separate key presses would arrive */
function type (chunks: string[], from: LineState = EMPTY_LINE): LineState {
    return chunks.reduce((state, chunk) => analyzeChunk(state, chunk).next, from)
}
const keys = (text: string): string[] => Array.from(text)

describe('tokenizeInput', () => {
    it('text, Enter, backspace, Ctrl-C, Ctrl-U', () => {
        assert.deepEqual(tokenizeInput('ls\x7f\x08\x03\x15\r'), [
            { type: 'text', text: 'ls' }, { type: 'backspace' }, { type: 'backspace' }, { type: 'reset' }, { type: 'kill' }, { type: 'enter' },
        ])
    })

    it('CR LF is one Enter, a lone LF is one too', () => {
        assert.deepEqual(tokenizeInput('a\r\nb\n').map(x => x.type), ['text', 'enter', 'text', 'enter'])
    })

    it('keys that edit the line in ways that cannot be followed', () => {
        for (const key of [
            `${ESC}[A`, `${ESC}[B`, `${ESC}[C`, `${ESC}[D`, `${ESC}OA`, `${ESC}[H`, `${ESC}[F`, `${ESC}[3~`, `${ESC}[1;5D`, `${ESC}b`, `${ESC}f`,
            `${ESC}\r`, `${ESC}`, '\t', '\x01', '\x05', '\x0b', '\x12', '\x17', '\x19', '\x1a', '\x00', '\u0085', `${ESC}[13u`, `${ESC}[<0;10;5M`,
        ]) {
            assert.deepEqual(tokenizeInput(key), [{ type: 'unknown' }], JSON.stringify(key))
        }
    })

    it('Ctrl-O runs the line in bash and counts as Enter', () => {
        assert.deepEqual(tokenizeInput('ls\x0f'), [{ type: 'text', text: 'ls' }, { type: 'enter' }])
        const a = analyzeChunk({ known: true, text: 'rm -rf /srv' }, '\x0f')
        assert.equal(a.kind, 'enter')
        assert.deepEqual(a.line, { known: true, text: 'rm -rf /srv' })
    })

    it('Alt+Enter is not an Enter', () => {
        assert.deepEqual(tokenizeInput(`${ESC}\r`).map(x => x.type), ['unknown'])
    })

    it('answers of the terminal change nothing', () => {
        for (const report of [
            `${ESC}[I`, `${ESC}[O`, `${ESC}[12;40R`, `${ESC}[?1;2c`, `${ESC}[>0;276;0c`, `${ESC}[0n`, `${ESC}[?2004;1$y`,
            `${ESC}]11;rgb:0000/0000/0000\x07`, `${ESC}]10;rgb:ffff/ffff/ffff${ESC}\\`, `${ESC}P1$r0m${ESC}\\`, '\x0c', '\x04',
        ]) {
            assert.deepEqual(tokenizeInput(report), [{ type: 'ignore' }], JSON.stringify(report))
        }
    })

    it('an old-style mouse report takes its three bytes with it', () => {
        assert.deepEqual(tokenizeInput(`${ESC}[M !!x`), [{ type: 'unknown' }, { type: 'text', text: 'x' }])
    })

    it('a sequence cut short swallows the rest', () => {
        assert.deepEqual(tokenizeInput(`${ESC}[12;`), [{ type: 'unknown' }])
        assert.deepEqual(tokenizeInput(`${ESC}]11;rgb`), [{ type: 'unknown' }])
    })

    it('bracketed paste, complete and cut in two', () => {
        assert.deepEqual(tokenizeInput(`a${ESC}[200~b\rc${ESC}[201~d`), [
            { type: 'text', text: 'a' }, { type: 'paste', text: 'b\rc', complete: true }, { type: 'text', text: 'd' },
        ])
        assert.deepEqual(tokenizeInput(`${ESC}[200~abc`), [{ type: 'paste', text: 'abc', complete: false }])
        assert.deepEqual(tokenizeInput(`def${ESC}[201~\r`, true), [{ type: 'paste', text: 'def', complete: true }, { type: 'enter' }])
    })

    it('an end marker inside a paste cannot smuggle an Enter past the paste', () => {
        // What follows the first end marker is outside the paste, and is seen as such
        const tokens = tokenizeInput(`${ESC}[200~echo${ESC}[201~\rrm -rf /\r${ESC}[201~`)
        assert.deepEqual(tokens.map(x => x.type), ['paste', 'enter', 'text', 'enter', 'unknown'])
    })
})

describe('the tracked line', () => {
    it('follows plain typing', () => {
        assert.deepEqual(type(keys('ls -la')), { known: true, text: 'ls -la' })
        assert.deepEqual(type(['ls', ' -la']), { known: true, text: 'ls -la' })
    })

    it('backspace removes one character, also a non-BMP one, and stops at the start', () => {
        assert.deepEqual(type([...keys('lss'), '\x7f']), { known: true, text: 'ls' })
        assert.deepEqual(type(['a😀', '\x7f']), { known: true, text: 'a' })
        assert.deepEqual(type(['a', '\x7f', '\x7f', '\x08']), { known: true, text: '' })
    })

    it('Enter and Ctrl-C start a fresh line, also from unknown', () => {
        assert.deepEqual(type(['ls', '\r']), EMPTY_LINE)
        assert.deepEqual(type(['ls', '\x03']), EMPTY_LINE)
        assert.deepEqual(type(['\x03'], UNKNOWN_LINE), EMPTY_LINE)
        assert.deepEqual(type(['\r'], UNKNOWN_LINE), EMPTY_LINE)
    })

    it('Ctrl-U empties a known line and cannot rescue an unknown one', () => {
        assert.deepEqual(type(['rm x', '\x15']), EMPTY_LINE)
        assert.deepEqual(type(['rm x', `${ESC}[D`, '\x15']), UNKNOWN_LINE)
    })

    it('gives up on cursor keys, history, completion and word deletion, and stays given up', () => {
        for (const key of [`${ESC}[A`, `${ESC}[D`, '\t', '\x12', '\x17', '\x01', `${ESC}b`, `${ESC}[3~`]) {
            assert.deepEqual(type(['ls', key]), UNKNOWN_LINE, JSON.stringify(key))
            assert.deepEqual(type(['ls', key, 'x', '\x7f']), UNKNOWN_LINE)
        }
    })

    it('is not disturbed by focus and cursor reports', () => {
        assert.deepEqual(type(['ls', `${ESC}[O`, `${ESC}[I`, `${ESC}[3;1R`, ' x']), { known: true, text: 'ls x' })
    })

    it('a single-line bracketed paste is typed text; one with control characters is not followed', () => {
        assert.deepEqual(type(['echo ', `${ESC}[200~hello world${ESC}[201~`]), { known: true, text: 'echo hello world' })
        assert.deepEqual(type(['echo ', `${ESC}[200~a\tb${ESC}[201~`]), UNKNOWN_LINE)
        assert.deepEqual(type(['echo ', `${ESC}[200~a${ESC}[Ab${ESC}[201~`]), UNKNOWN_LINE)
    })

    it('a paste cut in two is put together', () => {
        const half = analyzeChunk(EMPTY_LINE, `${ESC}[200~abc`)
        assert.equal(half.next.pasting, true)
        assert.deepEqual(analyzeChunk(half.next, `def${ESC}[201~`).next, { known: true, text: 'abcdef' })
    })

    it('gives up on a line longer than the cap', () => {
        assert.deepEqual(type(['x'.repeat(MAX_LINE_LENGTH), 'y']), UNKNOWN_LINE)
        assert.equal(type(['x'.repeat(MAX_LINE_LENGTH)]).known, true)
    })

    it('applyToken leaves the state it is given untouched', () => {
        const state = Object.freeze({ known: true, text: 'ab' })
        assert.deepEqual(applyToken(state, { type: 'backspace' }), { known: true, text: 'a' })
        assert.deepEqual(state, { known: true, text: 'ab' })
    })
})

describe('analyzeChunk', () => {
    it('a typed Enter: the line before it, nothing of its own', () => {
        const a = analyzeChunk({ known: true, text: 'rm -rf /' }, '\r')
        assert.equal(a.kind, 'enter')
        assert.deepEqual(a.line, { known: true, text: 'rm -rf /' })
        assert.equal(a.ownInput, false)
        assert.deepEqual(a.next, EMPTY_LINE)
    })

    it('a command sent with its Enter (a snippet): the line includes the chunk', () => {
        const a = analyzeChunk({ known: true, text: 'sudo ' }, 'reboot\r')
        assert.equal(a.kind, 'enter')
        assert.deepEqual(a.line, { known: true, text: 'sudo reboot' })
        assert.equal(a.ownInput, true)
    })

    it('Enter on an unknown line', () => {
        const a = analyzeChunk(UNKNOWN_LINE, '\r')
        assert.equal(a.kind, 'enter')
        assert.equal(a.line.known, false)
    })

    it('no Enter, no question', () => {
        assert.equal(analyzeChunk(EMPTY_LINE, 'ls').kind, 'none')
        assert.equal(analyzeChunk(EMPTY_LINE, `${ESC}[A`).kind, 'none')
        assert.equal(analyzeChunk(EMPTY_LINE, `${ESC}[200~one line${ESC}[201~`).kind, 'none')
    })

    it('a bracketed paste with a line break is multi-line, markers left out of the text', () => {
        const a = analyzeChunk(EMPTY_LINE, `${ESC}[200~cd /\rrm -rf *${ESC}[201~`)
        assert.equal(a.kind, 'multiline')
        assert.equal(a.text, 'cd /\rrm -rf *')
        assert.deepEqual(a.next, UNKNOWN_LINE)
    })

    it('several lines without paste markers are multi-line', () => {
        const a = analyzeChunk(EMPTY_LINE, 'cd /\rrm -rf *\r')
        assert.equal(a.kind, 'multiline')
        assert.equal(a.text, 'cd /\nrm -rf *\n')
        assert.deepEqual(a.next, EMPTY_LINE)
        assert.equal(analyzeChunk(EMPTY_LINE, 'a\rb').kind, 'multiline')
        assert.equal(analyzeChunk(EMPTY_LINE, '\r\r').kind, 'multiline')
    })

    it('a paste followed by Enter in one chunk is one Enter when the paste has one line', () => {
        const a = analyzeChunk(EMPTY_LINE, `${ESC}[200~uptime${ESC}[201~\r`)
        assert.equal(a.kind, 'enter')
        assert.deepEqual(a.line, { known: true, text: 'uptime' })
    })

    it('an Enter followed only by a terminal report is still one Enter', () => {
        assert.equal(analyzeChunk({ known: true, text: 'ls' }, `\r${ESC}[O`).kind, 'enter')
    })
})
