import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { QuietState, normalizeNotifyMode, notificationText, quietCheck, quietOutput, shouldNotify } from '../src/model/notify'

const long = { durationMs: 20000, exitCode: 0, explicitEnd: true }
const away = { mode: 'all' as const, thresholdSeconds: 15, watched: false }

test('notify for a long command in a tab nobody is looking at', () => {
    assert.equal(shouldNotify(long, away), true)
    assert.equal(shouldNotify({ ...long, exitCode: 1 }, away), true)
    assert.equal(shouldNotify({ ...long, exitCode: null }, away), true)
    assert.equal(shouldNotify({ ...long, durationMs: 15000 }, away), true, 'exactly the threshold')
})

test('no notification when watched, short, off or not really finished', () => {
    assert.equal(shouldNotify(long, { ...away, watched: true }), false)
    assert.equal(shouldNotify({ ...long, durationMs: 14999 }, away), false)
    assert.equal(shouldNotify(long, { ...away, mode: 'off' }), false)
    assert.equal(shouldNotify({ ...long, explicitEnd: false }, away), false, 'end inferred from the next prompt')
    assert.equal(shouldNotify({ ...long, durationMs: null }, away), false)
    assert.equal(shouldNotify({ ...long, durationMs: NaN }, away), false)
    assert.equal(shouldNotify(long, { ...away, thresholdSeconds: NaN }), false)
})

test('failures only', () => {
    const failures = { ...away, mode: 'failures' as const }
    assert.equal(shouldNotify(long, failures), false)
    assert.equal(shouldNotify({ ...long, exitCode: 2 }, failures), true)
    assert.equal(shouldNotify({ ...long, exitCode: -1 }, failures), true)
    assert.equal(shouldNotify({ ...long, exitCode: null }, failures), false, 'unknown status is not a failure')
})

test('unknown mode in the config means off', () => {
    assert.equal(normalizeNotifyMode('all'), 'all')
    assert.equal(normalizeNotifyMode('failures'), 'failures')
    for (const bad of ['ALL', '', null, undefined, true, 1, {}]) {
        assert.equal(normalizeNotifyMode(bad), 'off')
    }
})

test('notification text', () => {
    assert.deepEqual(
        notificationText({ tabTitle: 'build box', command: 'make  -j8 all', includeCommand: true, exitCode: 0, durationMs: 65000 }),
        { title: 'build box', body: 'make -j8 all\nSucceeded after 1m 05s' },
    )
    assert.deepEqual(
        notificationText({ tabTitle: 'build box', command: 'make', includeCommand: true, exitCode: 2, durationMs: 20000 }),
        { title: 'build box', body: 'make\nFailed (exit 2) after 20s' },
    )
    assert.equal(
        notificationText({ tabTitle: 't', command: '', includeCommand: true, exitCode: null, durationMs: 20000 }).body,
        'Finished after 20s',
    )
})

test('the command line is left out unless asked for, and is cut and cleaned when shown', () => {
    const secret = 'mysql -pS3cret'
    const hidden = notificationText({ tabTitle: 't', command: secret, includeCommand: false, exitCode: 0, durationMs: 20000 })
    assert.ok(!JSON.stringify(hidden).includes('S3cret'))
    assert.equal(hidden.body, 'Succeeded after 20s')

    const shown = notificationText({ tabTitle: '\x1b]0;x\x07 \u202etab\n2', command: `echo \x1b[31m${'x'.repeat(200)}`, includeCommand: true, exitCode: 0, durationMs: 20000 })
    assert.equal(shown.title, 'tab 2')
    const [command, summary] = shown.body.split('\n')
    assert.equal(Array.from(command).length, 80)
    assert.ok(command.startsWith('echo xxx') && command.endsWith('…'))
    assert.equal(summary, 'Succeeded after 20s')
    assert.equal(notificationText({ tabTitle: ' \x07 ', command: null, includeCommand: true, exitCode: 0, durationMs: 1 }).title, 'Terminal')
})

test('quiet watch: output, then silence, tells once', () => {
    const state: QuietState = { active: false, lastOutputAt: 0 }
    assert.equal(quietCheck(state, 100000, 10, false), 'wait', 'nothing happened since it was armed')
    quietOutput(state, 100000)
    assert.equal(quietCheck(state, 105000, 10, false), 'wait')
    quietOutput(state, 108000)
    assert.equal(quietCheck(state, 117999, 10, false), 'wait')
    assert.equal(quietCheck(state, 118000, 10, false), 'notify')
    assert.equal(quietCheck(state, 130000, 10, false), 'wait', 'only once per burst of output')
})

test('quiet watch: silence the user saw is not reported, the next one is', () => {
    const state: QuietState = { active: false, lastOutputAt: 0 }
    quietOutput(state, 1000)
    assert.equal(quietCheck(state, 20000, 10, true), 'seen')
    assert.equal(quietCheck(state, 30000, 10, false), 'wait')
    quietOutput(state, 40000)
    assert.equal(quietCheck(state, 60000, 10, false), 'notify')
})
