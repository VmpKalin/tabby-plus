import test from 'node:test'
import assert from 'node:assert/strict'
import { COMMAND_TIMEOUT, NOT_STARTED_TIMEOUT, PROMPT_QUIET_TIME, SILENT_SHELL_DELAY, StartupWatch, commandForDisplay, decideStartup, isUserInput } from '../src/model/startup'

const ESC = '\x1b'
const fresh = (patch: Partial<StartupWatch> = {}): StartupWatch => ({ since: 0, startedAt: null, openSince: null, lastOutput: null, userInput: false, ...patch })

test('a pane that was never shown is waited for, but not for ever', () => {
    assert.equal(decideStartup(fresh(), 1000), 'wait')
    assert.equal(decideStartup(fresh(), NOT_STARTED_TIMEOUT), 'wait')
    assert.equal(decideStartup(fresh(), NOT_STARTED_TIMEOUT + 1), 'expired')
})

test('a started pane gets its command once the output has been quiet', () => {
    const watch = fresh({ startedAt: 1000, openSince: 2000, lastOutput: 2500 })
    assert.equal(decideStartup(watch, 2500 + PROMPT_QUIET_TIME - 1), 'wait')
    assert.equal(decideStartup(watch, 2500 + PROMPT_QUIET_TIME), 'type')
})

test('a shell that prints nothing gets it after a fixed delay', () => {
    const watch = fresh({ startedAt: 1000, openSince: 2000 })
    assert.equal(decideStartup(watch, 2000 + SILENT_SHELL_DELAY - 1), 'wait')
    assert.equal(decideStartup(watch, 2000 + SILENT_SHELL_DELAY), 'type')
})

test('a session that is still connecting is waited for up to the limit, counted from its start', () => {
    const watch = fresh({ since: 0, startedAt: NOT_STARTED_TIMEOUT - 10 })
    // the never-shown limit no longer applies once the pane has started
    assert.equal(decideStartup(watch, NOT_STARTED_TIMEOUT + 1000), 'wait')
    assert.equal(decideStartup(watch, watch.startedAt! + COMMAND_TIMEOUT), 'wait')
    assert.equal(decideStartup(watch, watch.startedAt! + COMMAND_TIMEOUT + 1), 'expired')
    // too late even if the shell is ready by then
    assert.equal(decideStartup({ ...watch, openSince: 1, lastOutput: 1 }, watch.startedAt! + COMMAND_TIMEOUT + 1), 'expired')
})

test('nothing is typed once the user has typed, however ready the shell is', () => {
    assert.equal(decideStartup(fresh({ startedAt: 1000, openSince: 2000, lastOutput: 2500, userInput: true }), 9000), 'user-input')
    assert.equal(decideStartup(fresh({ userInput: true }), 10), 'user-input')
})

test('answers of the terminal to a program are not the user typing', () => {
    for (const reply of [
        `${ESC}[12;1R`, // cursor position
        `${ESC}[0n`, // status
        `${ESC}[?1;2c`, `${ESC}[>0;276;0c`, // device attributes
        `${ESC}[?2026;2$y`, // mode report
        `${ESC}[8;24;80t`, // window size
        `${ESC}[?0u`, // keyboard protocol
        `${ESC}[I`, `${ESC}[O`, // focus
        `${ESC}]11;rgb:0000/0000/0000\x07`, `${ESC}]10;rgb:ffff/ffff/ffff${ESC}\\`, // colours
        `${ESC}P>|xterm.js(5.3.0)${ESC}\\`, // version
        `${ESC}[?1;2c${ESC}[12;1R`, // several at once
    ]) {
        assert.equal(isUserInput(reply), false, JSON.stringify(reply))
    }
    assert.equal(isUserInput(''), false)
})

test('keys are the user typing', () => {
    for (const keys of ['l', 'ls -la\r', '\r', '\x03', '\t', `${ESC}[A`, `${ESC}[B`, `${ESC}OP`, `${ESC}[3~`, `${ESC}`, 'é', `${ESC}[12;1Rx`, `x${ESC}[12;1R`]) {
        assert.equal(isUserInput(keys), true, JSON.stringify(keys))
    }
})

test('a command is shown on one line and cut when long', () => {
    assert.equal(commandForDisplay('  npm run dev \n'), 'npm run dev')
    assert.equal(commandForDisplay('a\n  b\r\nc'), 'a ⏎ b ⏎ c')
    const long = commandForDisplay('x'.repeat(500))
    assert.equal(long.length, 200)
    assert.ok(long.endsWith('…'))
})
