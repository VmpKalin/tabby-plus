import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { OutputHighlighter } from '../src/highlighter'
import { highlightLine } from '../src/model/highlight'
import { BlockTracker } from '../src/tracker'

const { Terminal } = createRequire(new URL('../../tabby-terminal/', import.meta.url))('@xterm/xterm')
const parts = (text: string) => highlightLine(text).tokens.map(x => `${x.kind}:${text.substring(x.start, x.end)}`)

test('log lines: time, level, values', () => {
    const line = '2026-12-22T14:00:50.123Z ERROR db timeout after 30s host=10.0.0.5 retry=3'
    assert.deepEqual(parts(line), ['dim:2026-12-22T14:00:50.123Z', 'error:ERROR', 'number:30s', 'key:host', 'link:10.0.0.5', 'key:retry', 'number:3'])
    assert.equal(highlightLine(line).level, 'error')
    assert.equal(highlightLine('time="x" level=warning msg="slow"').level, 'warning')
    assert.equal(highlightLine('[info] no error here').level, null)
    assert.equal(highlightLine('INFO retry after ERROR').level, null, 'the first level counts')
    assert.deepEqual(parts('10.1.2.3 - - [22/Dec/2026:14:00:50 +0000] "GET / HTTP/1.1" 502 157'),
        ['link:10.1.2.3', 'dim:22/Dec/2026:14:00:50 +0000', 'string:"GET / HTTP/1.1"', 'error:502', 'number:157'])
})

test('JSON: keys, strings, numbers, literals and the level', () => {
    const line = '{"level":"error","n":-1.5,"ok":true,"msg":"a \\"b\\""}'
    assert.deepEqual(parts(line), ['key:"level"', 'error:"error"', 'key:"n"', 'number:-1.5', 'key:"ok"', 'literal:true', 'key:"msg"', 'string:"a \\"b\\""'])
    assert.equal(highlightLine(line).level, 'error')
})

test('ansible', () => {
    assert.deepEqual(parts('TASK [Install key] *********'), ['heading:TASK [Install key]', 'dim:*********'])
    assert.equal(highlightLine('fatal: [web-1]: FAILED! => {"changed": false}').level, 'error')
    assert.equal(highlightLine('TASK [Show ERROR pages] ****').level, null)
})

test('ordinary text stays plain', () => {
    for (const line of ['The error was fixed and nothing failed today', 'README.md  package.json  src', 'v1.2.3-beta.1 of node-pty', 'it is ok, info follows', '']) {
        assert.deepEqual(parts(line), [], line)
    }
})

test('hostile lines are fast', () => {
    const started = performance.now()
    for (const line of ['"'.repeat(1e5), '"\\'.repeat(5e4), '1.'.repeat(5e4), 'a='.repeat(5e4), '-'.repeat(1e5), 'a-'.repeat(5e4), '1'.repeat(1e5), '[a'.repeat(5e4), 'http://'.repeat(2e4), '{"a":'.repeat(2e4)]) {
        highlightLine(line)
    }
    assert.ok(performance.now() - started < 500, `${performance.now() - started} ms`)
})

function setup (rows = 8) {
    const xterm = new Terminal({ allowProposedApi: true, cols: 40, rows, scrollback: 1000 })
    const settings = { commandBars: true, guessCommands: true, gutterMarks: false, rulerMarks: 'off' as const, showDuration: false, durationThreshold: 0, maxBlocks: 100, bands: false, labels: false, types: { detectByContent: false, enabled: {} } }
    const tracker = new BlockTracker(xterm, () => settings)
    const painted: { x: number, width: number, line: number, marker: any }[] = []
    const register = xterm.registerDecoration.bind(xterm)
    xterm.registerDecoration = (options: any) => {
        painted.push({ x: options.x, width: options.width, line: options.marker.line, marker: options.marker })
        return register(options)
    }
    let on = true
    const highlighter = new OutputHighlighter(xterm, tracker, () => on, () => null)
    const alive = () => painted.filter(x => !x.marker.isDisposed).map(x => [x.line, x.x, x.width])
    return { xterm, highlighter, painted, alive, write: (s: string) => new Promise<void>(r => xterm.write(s, r)), off: () => { on = false } }
}

test('only uncoloured cells on screen are painted, at the right columns', async () => {
    const { highlighter, alive, painted, write, off, xterm } = setup()
    await write('a \x1b[31mERROR\x1b[0m ERROR\r\n\u4f60\u597d 42\r\n' + 'x'.repeat(38) + ' 1234\r\nlast 7')
    highlighter.update()
    assert.deepEqual(alive(), [[0, 8, 5], [1, 5, 2], [2, 39, 1], [3, 0, 3]], 'the cursor row is left alone')
    const before = painted.length
    highlighter.update()
    assert.equal(painted.length, before, 'nothing is done twice')
    await write('\r\n'.repeat(20))
    highlighter.update()
    assert.deepEqual(alive(), [], 'scrolled away')
    xterm.scrollToTop()
    highlighter.update()
    assert.equal(alive().length, 5, 'and the last line, which has no cursor any more')
    off()
    highlighter.update()
    assert.deepEqual(alive(), [])
    highlighter.dispose()
})
