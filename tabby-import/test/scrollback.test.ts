import test from 'node:test'
import assert from 'node:assert/strict'
import { isAutomationDenied, renderScrollback, supportsScrollback, TERMINAL_HISTORY_SCRIPT, ttyDevice } from '../src/model/scrollback'

const OPTIONS = { maxLines: 100, footer: 'imported from Terminal' }

test('only Terminal on macOS offers its buffer', () => {
    assert.equal(supportsScrollback('Terminal', 'darwin'), true)
    assert.equal(supportsScrollback('Visual Studio Code', 'darwin'), false)
    assert.equal(supportsScrollback('Terminal', 'linux'), false)
})

test('the device name is given the way Terminal reports it', () => {
    assert.equal(ttyDevice('ttys004'), '/dev/ttys004')
    assert.equal(ttyDevice('/dev/ttys004'), '/dev/ttys004')
})

test('the script takes the device as an argument and only reads', () => {
    assert.match(TERMINAL_HISTORY_SCRIPT, /item 1 of argv/)
    assert.match(TERMINAL_HISTORY_SCRIPT, /history of t/)
    assert.doesNotMatch(TERMINAL_HISTORY_SCRIPT, /do script|keystroke|set (contents|history)/)
})

test('a refused automation permission is recognised', () => {
    assert.equal(isAutomationDenied('execution error: Not authorized to send Apple events to Terminal. (-1743)'), true)
    assert.equal(isAutomationDenied('execution error: Terminal got an error: Can’t get tab 1. (-1728)'), false)
})

test('the buffer is dimmed, ends with the separator and uses CR LF', () => {
    assert.equal(
        renderScrollback('me@mac ~ % ls\na  b\nme@mac ~ % \n\n\n', OPTIONS),
        '\x1b[2mme@mac ~ % ls\r\na  b\r\nme@mac ~ %\x1b[0m\r\n\x1b[2;3m── imported from Terminal ──\x1b[0m\r\n',
    )
})

test('only the last lines are kept', () => {
    const text = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n')
    const out = renderScrollback(text, { ...OPTIONS, maxLines: 3 })
    assert.equal(out.includes('line 6'), false)
    assert.match(out, /line 7\r\nline 8\r\nline 9/)
})

test('escape sequences in the imported text are disarmed', () => {
    const out = renderScrollback('safe\x1b]0;title\x07 \x1b[31mred\x9b2J\ttab', OPTIONS)
    const body = out.slice('\x1b[2m'.length, out.indexOf('\x1b[0m'))
    assert.equal(body, 'safe]0;title [31mred2J\ttab')
})

test('an empty buffer prints nothing, not even the separator', () => {
    assert.equal(renderScrollback('\n \n\n', OPTIONS), '')
})
