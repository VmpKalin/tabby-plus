import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TextRenderer, stripEscapeSequences } from '../src/model/textRenderer'

/** Feeds the text in every possible two-chunk split and checks the result is the same */
function everySplit (text: string, expected: string[], options = {}): void {
    for (let i = 0; i <= text.length; i++) {
        const r = new TextRenderer(options)
        const lines = [...r.feed(text.substring(0, i)), ...r.feed(text.substring(i))]
        const rest = r.flush()
        if (rest !== null) {
            lines.push(rest)
        }
        assert.deepEqual(lines, expected, `split at ${i}`)
    }
}

describe('escape stripping', () => {
    it('passes plain text and splits lines', () => {
        everySplit('one\r\ntwo\nthree', ['one', 'two', 'three'])
    })

    it('removes SGR colours and other CSI sequences', () => {
        everySplit('\x1b[1;31mred\x1b[0m \x1b[38:2::1:2:3mrgb\x1b[m\r\n', ['red rgb'])
        everySplit('a\x1b[?25lb\x1b[?2004hc\x1b[>4;2md\x1b[ qe\n', ['abcde'])
    })

    it('removes OSC ended by BEL and by ST', () => {
        everySplit('\x1b]0;title\x07prompt$ \x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\\n', ['prompt$ link'])
    })

    it('removes DCS, SOS, PM and APC strings; BEL does not end them', () => {
        everySplit('a\x1bP1$r0m\x07still\x1b\\b\x1b_apc\x1b\\c\x1b^pm\x1b\\d\x1bXsos\x1b\\e\n', ['abcde'])
    })

    it('handles 8-bit C1 controls', () => {
        everySplit('a\u009b31mb\u009d0;title\u009cc\u0090dcs\u009cd\u009d1;x\x07e\u0085f', ['abcde', 'f'])
    })

    it('removes charset selection and other two- and three-byte escapes', () => {
        everySplit('\x1b(B\x1b)0a\x1b=b\x1b>c\x1b7d\x1b8e\x1b#8f\n', ['abcdef'])
    })

    it('CAN and SUB abort a sequence', () => {
        everySplit('a\x1b[12\x18b\x1b]0;x\x1ac\n', ['abc'])
    })

    it('an escape inside a string starts a new sequence', () => {
        everySplit('\x1b]0;title\x1b[31mred\n', ['red'])
    })

    it('executes C0 controls inside a CSI sequence', () => {
        everySplit('ab\x1b[3\r1mX\n', ['Xb'])
    })

    it('drops NUL, BEL, DEL and other controls', () => {
        everySplit('a\x00b\x07c\x7fd\x0e\x0fe\n', ['abcde'])
    })

    it('does not grow on a never-ending OSC', () => {
        const r = new TextRenderer()
        assert.deepEqual(r.feed('\x1b]52;c;' + 'A'.repeat(100000)), [])
        assert.deepEqual(r.feed('\x07ok\n'), ['ok'])
    })

    it('caps the parameters it keeps of an endless CSI', () => {
        const r = new TextRenderer()
        assert.deepEqual(r.feed('\x1b[' + '1;'.repeat(50000) + 'mok\n'), ['ok'])
    })
})

describe('line rendering', () => {
    it('carriage return overwrites', () => {
        everySplit('10%\r50%\r100%\r\n', ['100%'])
        everySplit('long text\rab\n', ['abng text'])
    })

    it('carriage return with erase-to-end keeps only the new text', () => {
        everySplit('downloading 10%\r\x1b[Kdone\n', ['done'])
        everySplit('abcdef\r\x1b[2Kxy\n', ['xy'])
    })

    it('backspace moves back and the next character overwrites', () => {
        everySplit('abc\b\bX\n', ['aXc'])
        everySplit('pasword\b\b\b\bsword\x1b[K\n', ['password'])
        everySplit('\b\b\ba\n', ['a'])
    })

    it('shell-style erase: backspace, space, backspace', () => {
        everySplit('lss\b \b -l\n', ['ls -l'])
    })

    it('cursor moves within the line', () => {
        everySplit('abcdef\x1b[3Dx\n', ['abcxef'])
        everySplit('ab\x1b[3Cc\n', ['ab   c'])
        everySplit('abcdef\x1b[2Gx\n', ['axcdef'])
        everySplit('abcdef\x1b[1Kx\r\n', ['      x'])
    })

    it('insert, delete and erase characters', () => {
        everySplit('abcdef\x1b[4D\x1b[2P\n', ['abef'])
        everySplit('abcd\x1b[2D\x1b[2@xy\n', ['abxycd'])
        everySplit('abcdef\r\x1b[3X\n', ['   def'])
    })

    it('erase below truncates the line (zsh prompt redraw)', () => {
        everySplit('%' + ' '.repeat(79) + '\r \r\x1b[0m\x1b[Jhost% ls\x1b[K\r\n', ['host% ls'])
    })

    it('trims trailing blanks and keeps tabs inside', () => {
        everySplit('a\tb   \t\n', ['a\tb'])
    })

    it('ignores vertical moves and absurd counts', () => {
        const r = new TextRenderer({ maxLineLength: 100 })
        assert.deepEqual(r.feed('a\x1b[5A\x1b[2;3Hb\x1b[999999999Cc\n'), ['ab', 'c'])
    })

    it('cuts very long lines', () => {
        const r = new TextRenderer({ maxLineLength: 16 })
        assert.deepEqual(r.feed('x'.repeat(40) + '\n'), ['x'.repeat(16), 'x'.repeat(16), 'x'.repeat(8)])
    })

    it('keeps the unfinished line until flush', () => {
        const r = new TextRenderer()
        assert.deepEqual(r.feed('user@host:~$ '), [])
        assert.equal(r.flush(), 'user@host:~$')
        assert.equal(r.flush(), null)
    })

    it('keeps non-ASCII text', () => {
        everySplit('привіт \x1b[1m世界\x1b[0m 😀\n', ['привіт 世界 😀'])
    })

    it('stripEscapeSequences for a whole text', () => {
        assert.equal(stripEscapeSequences('\x1b[32mok\x1b[0m\r\nnext'), 'ok\nnext')
    })
})

describe('alternate screen', () => {
    const vim = 'before\r\n$ vim\r\n\x1b[?1049h\x1b[2J\x1b[Hfile contents\r\n~\r\n\x1b[?1049lafter\r\n'

    it('skips output while a full-screen program runs', () => {
        everySplit(vim, ['before', '$ vim', 'after'])
    })

    it('writes a marker when asked', () => {
        everySplit(vim, ['before', '$ vim', '[paused]', 'after'], { altScreenMarker: '[paused]' })
    })

    it('records everything when pausing is off', () => {
        everySplit(vim, ['before', '$ vim', 'file contents', '~', 'after'], { pauseInAltScreen: false, altScreenMarker: '[paused]' })
    })

    it('knows modes 47 and 1047 and combined parameters', () => {
        everySplit('a\x1b[?47hX\x1b[?47lb\x1b[?25;1047hY\x1b[?1047lc\n', ['abc'])
    })

    it('keeps the line that was on the main screen', () => {
        everySplit('prompt$ \x1b[?1049hjunk\r\n\x1b[?1049lls\n', ['prompt$ ls'])
    })

    it('reports the state', () => {
        const r = new TextRenderer()
        r.feed('\x1b[?1049h')
        assert.equal(r.altScreen, true)
        r.feed('\x1b[?1049l')
        assert.equal(r.altScreen, false)
    })

    it('reset leaves the alternate screen, so a missed exit cannot mute the log for good', () => {
        const r = new TextRenderer()
        r.feed('\x1b[?1049hjunk')
        r.reset()
        assert.equal(r.altScreen, false)
        assert.deepEqual(r.feed('visible\n'), ['visible'])
    })

    it('reset drops a half-read sequence', () => {
        const r = new TextRenderer()
        r.feed('abc\x1b]0;tit')
        r.reset()
        assert.deepEqual(r.feed('le\n'), ['le'])
    })
})
