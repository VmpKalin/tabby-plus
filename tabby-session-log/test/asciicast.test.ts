import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CastEncoder, encodeCastEvent, encodeCastHeader } from '../src/model/asciicast'

function parse (line: string): any {
    assert.ok(line.endsWith('\n'))
    assert.equal(line.indexOf('\n'), line.length - 1, 'one line per event')
    // Must survive a UTF-8 round trip unchanged, or the file is not valid UTF-8
    assert.equal(Buffer.from(line, 'utf8').toString('utf8'), line)
    return JSON.parse(line)
}

describe('asciicast header', () => {
    it('has the required fields', () => {
        assert.deepEqual(parse(encodeCastHeader({ width: 120, height: 40, startedAt: 1796861149123 })), { version: 2, width: 120, height: 40, timestamp: 1796861149, env: { TABBY_SESSION_LOG: '1' } })
    })

    it('cleans the title and repairs a bad size', () => {
        assert.deepEqual(parse(encodeCastHeader({ width: NaN, height: 0, startedAt: 0, title: 'a\x1b]0;x\x07\nb"' + 'c'.repeat(500) })), {
            version: 2, width: 80, height: 24, timestamp: 0, title: ('a ]0;x  b"' + 'c'.repeat(500)).substring(0, 200), env: { TABBY_SESSION_LOG: '1' },
        })
    })
})

describe('asciicast events', () => {
    it('writes [time, code, data]', () => {
        assert.deepEqual(parse(encodeCastEvent(1.5, 'o', 'hi\r\n')), [1.5, 'o', 'hi\r\n'])
        assert.deepEqual(parse(encodeCastEvent(0.1234567891, 'o', 'x')), [0.123457, 'o', 'x'])
        assert.deepEqual(parse(encodeCastEvent(-1, 'o', 'x')), [0, 'o', 'x'])
        assert.deepEqual(parse(encodeCastEvent(NaN, 'm', '')), [0, 'm', ''])
    })

    it('escapes every control character', () => {
        let all = ''
        for (let i = 0; i < 0x20; i++) {
            all += String.fromCharCode(i)
        }
        all += '\x7f"\\\u2028\u2029'
        const line = encodeCastEvent(0, 'o', all)
        // eslint-disable-next-line no-control-regex
        assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(line))
        assert.deepEqual(parse(line), [0, 'o', all])
    })

    it('escapes a lone surrogate instead of writing invalid UTF-8', () => {
        const line = encodeCastEvent(0, 'o', 'a\ud83db')
        assert.deepEqual(parse(line), [0, 'o', 'a\ud83db'])
    })
})

describe('asciicast encoder', () => {
    it('stamps events with seconds since the start', () => {
        const e = new CastEncoder(1000)
        assert.deepEqual(parse(e.output(Buffer.from('a'), 1000)), [0, 'o', 'a'])
        assert.deepEqual(parse(e.output(Buffer.from('b'), 3500)), [2.5, 'o', 'b'])
        assert.deepEqual(parse(e.resize(100, 50, 4000)), [3, 'r', '100x50'])
        assert.deepEqual(parse(e.marker('note', 4001)), [3.001, 'm', 'note'])
    })

    it('time never goes back', () => {
        const e = new CastEncoder(1000)
        e.output(Buffer.from('a'), 5000)
        assert.deepEqual(parse(e.output(Buffer.from('b'), 2000)), [4, 'o', 'b'])
    })

    it('holds back a character split between chunks, at every byte', () => {
        const text = 'aé世😀\x1b[0m'
        const bytes = Buffer.from(text)
        for (let i = 0; i <= bytes.length; i++) {
            const e = new CastEncoder(0)
            const lines = [e.output(bytes.subarray(0, i), 0), e.output(bytes.subarray(i), 0), e.end(0)].filter(x => x)
            assert.equal(lines.map(x => parse(x)[2]).join(''), text, `split at ${i}`)
        }
    })

    it('a chunk with only half a character gives no event', () => {
        const e = new CastEncoder(0)
        assert.equal(e.output(Buffer.from([0xf0, 0x9f]), 0), '')
        assert.deepEqual(parse(e.output(Buffer.from([0x98, 0x80]), 0)), [0, 'o', '😀'])
    })

    it('invalid bytes become replacement characters and the line stays valid', () => {
        const e = new CastEncoder(0)
        assert.deepEqual(parse(e.output(Buffer.from([0x61, 0xff, 0xc3, 0x28, 0x80, 0x62]), 0)), [0, 'o', 'a\ufffd\ufffd(\ufffdb'])
        assert.equal(e.output(Buffer.from([0xe4, 0xb8]), 0), '')
        assert.deepEqual(parse(e.end(0)), [0, 'o', '\ufffd'])
        assert.equal(e.end(0), '')
    })

    it('reset forgets held-back bytes; restart resets the clock', () => {
        const e = new CastEncoder(0)
        e.output(Buffer.from([0xe4, 0xb8]), 5000)
        e.reset()
        assert.deepEqual(parse(e.output(Buffer.from('x'), 6000)), [6, 'o', 'x'])
        e.restart(10000)
        assert.deepEqual(parse(e.output(Buffer.from('y'), 10500)), [0.5, 'o', 'y'])
    })
})
