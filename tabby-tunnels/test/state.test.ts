import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import {
    INITIAL_STATE, ReconnectPolicy, TunnelEvent, TunnelState, appendLog, backoffDelay, isActive, isRetryableFailure,
    nextTunnelState, normalizeReconnectSettings, phaseBadgeClass, phaseLabel, sanitizeLogLine,
} from '../src/model/state'

const policy: ReconnectPolicy = { enabled: true, maxAttempts: 3, baseDelayMs: 2000, maxDelayMs: 10000 }
const off: ReconnectPolicy = { ...policy, enabled: false }
const run = (events: TunnelEvent[], p = policy, from: TunnelState = INITIAL_STATE) => events.reduce((state, event) => nextTunnelState(state, event, p), from)
const lost = (now = 1000): TunnelEvent => ({ type: 'failed', message: 'Connection lost', retryable: true, now })
const denied = (now = 1000): TunnelEvent => ({ type: 'failed', message: 'Authentication failed', retryable: false, now })

test('off -> connecting -> on -> off', () => {
    assert.equal(INITIAL_STATE.phase, 'off')
    const connecting = run([{ type: 'start' }])
    assert.equal(connecting.phase, 'connecting')
    const on = run([{ type: 'connected' }], policy, connecting)
    assert.deepEqual([on.phase, on.established, on.error], ['on', true, null])
    assert.deepEqual(run([{ type: 'stop' }], policy, on), INITIAL_STATE)
})

test('events that do not apply change nothing', () => {
    assert.equal(run([{ type: 'connected' }]).phase, 'off')
    assert.equal(run([lost()]).phase, 'off')
    assert.equal(run([{ type: 'retry' }]).phase, 'off')
    const on = run([{ type: 'start' }, { type: 'connected' }])
    assert.equal(nextTunnelState(on, { type: 'start' }, policy), on)
    assert.equal(nextTunnelState(on, { type: 'retry' }, policy), on)
})

test('a start the user watches is not retried, whatever the failure', () => {
    const failed = run([{ type: 'start' }, lost()])
    assert.deepEqual([failed.phase, failed.error, failed.retryAt], ['error', 'Connection lost', null])
    assert.equal(isActive(failed), false)
    assert.equal(run([{ type: 'start' }], policy, failed).phase, 'connecting')
})

test('a dropped connection is an error when reconnecting is off', () => {
    const state = run([{ type: 'start' }, { type: 'connected' }, lost()], off)
    assert.deepEqual([state.phase, state.error], ['error', 'Connection lost'])
})

test('a dropped connection reconnects with growing waits, up to the cap', () => {
    let state = run([{ type: 'start' }, { type: 'connected' }, lost(1000)])
    assert.deepEqual([state.phase, state.attempt, state.retryAt], ['waiting', 1, 3000])
    assert.equal(isActive(state), true)
    state = run([{ type: 'retry' }], policy, state)
    assert.deepEqual([state.phase, state.attempt], ['connecting', 1])
    state = run([lost(5000)], policy, state)
    assert.deepEqual([state.phase, state.attempt, state.retryAt], ['waiting', 2, 9000])
    state = run([{ type: 'retry' }, lost(10000)], policy, state)
    assert.deepEqual([state.phase, state.attempt, state.retryAt], ['waiting', 3, 18000])
    state = run([{ type: 'retry' }, lost(20000)], policy, state)
    assert.deepEqual([state.phase, state.attempt, state.retryAt], ['error', 3, null], 'gives up after maxAttempts')
})

test('a successful reconnect resets the attempt count', () => {
    const state = run([{ type: 'start' }, { type: 'connected' }, lost(), { type: 'retry' }, lost(), { type: 'retry' }, { type: 'connected' }])
    assert.deepEqual([state.phase, state.attempt, state.error], ['on', 0, null])
    assert.equal(run([lost(0)], policy, state).attempt, 1)
})

test('never reconnects after an authentication or host key failure', () => {
    const dropped = run([{ type: 'start' }, { type: 'connected' }, lost(), { type: 'retry' }])
    const state = run([denied()], policy, dropped)
    assert.deepEqual([state.phase, state.error, state.retryAt], ['error', 'Authentication failed', null])
    assert.equal(run([{ type: 'retry' }], policy, state).phase, 'error')
    assert.equal(run([{ type: 'start' }, { type: 'connected' }, denied()]).phase, 'error')
})

test('a start at launch is retried like a dropped connection, but not after a refusal', () => {
    assert.equal(run([{ type: 'start', auto: true }, lost()]).phase, 'waiting')
    assert.equal(run([{ type: 'start', auto: true }, denied()]).phase, 'error')
    assert.equal(run([{ type: 'start', auto: true }, lost()], off).phase, 'error')
})

test('stop cancels a pending reconnect; a manual start begins anew', () => {
    const waiting = run([{ type: 'start', auto: true }, lost()])
    assert.deepEqual(run([{ type: 'stop' }], policy, waiting), INITIAL_STATE)
    const restarted = run([{ type: 'start' }], policy, waiting)
    assert.deepEqual([restarted.phase, restarted.attempt, restarted.auto, restarted.established], ['connecting', 0, false, false])
})

test('backoff', () => {
    assert.deepEqual([1, 2, 3, 4, 5].map(x => backoffDelay(x, policy)), [2000, 4000, 8000, 10000, 10000])
    assert.equal(backoffDelay(0, policy), 2000)
    assert.equal(backoffDelay(5000, policy), 10000)
})

test('which failures may be retried', () => {
    for (const kind of ['dns', 'refused', 'timeout', 'network-unreachable', 'host-unreachable', 'connection-lost', 'handshake-closed', 'jump-tunnel-failed', 'proxy-failed']) {
        assert.equal(isRetryableFailure(kind, 'connect'), true, kind)
    }
    for (const kind of [
        'auth-failed', 'auth-cancelled', 'host-key-rejected', 'cancelled', 'key-encrypted', 'key-wrong-passphrase', 'key-not-found',
        'agent-unavailable', 'algorithm-mismatch', 'port-in-use', 'port-privileged', 'address-unavailable', 'forward-denied', 'config', 'unknown', '', null, undefined,
    ]) {
        assert.equal(isRetryableFailure(kind, 'connect'), false, String(kind))
    }
    // The server hanging up in the middle of a login is not retried either
    assert.equal(isRetryableFailure('connection-lost', 'auth'), false)
    assert.equal(isRetryableFailure('timeout', 'key'), false)
    assert.equal(isRetryableFailure('connection-lost'), true)
})

test('reconnect settings are pulled into range', () => {
    assert.deepEqual(normalizeReconnectSettings(undefined), { maxAttempts: 5, baseDelayMs: 2000, maxDelayMs: 60000 })
    assert.deepEqual(normalizeReconnectSettings({ maxAttempts: 1000, baseDelaySeconds: 0, maxDelaySeconds: 99999 }), { maxAttempts: 20, baseDelayMs: 1000, maxDelayMs: 600000 })
    assert.deepEqual(normalizeReconnectSettings({ maxAttempts: 'x', baseDelaySeconds: 30, maxDelaySeconds: 5 }), { maxAttempts: 5, baseDelayMs: 30000, maxDelayMs: 30000 })
    assert.deepEqual(normalizeReconnectSettings({ maxAttempts: -3, baseDelaySeconds: null, maxDelaySeconds: '120' }), { maxAttempts: 1, baseDelayMs: 1000, maxDelayMs: 120000 })
})

test('labels', () => {
    assert.equal(phaseLabel(INITIAL_STATE, 0, 5), 'Off')
    assert.equal(phaseLabel(run([{ type: 'start' }]), 0, 5), 'Connecting')
    assert.equal(phaseLabel(run([{ type: 'start' }, { type: 'connected' }]), 0, 5), 'On')
    const waiting = run([{ type: 'start' }, { type: 'connected' }, lost(1000)])
    assert.equal(phaseLabel(waiting, 1500, 3), 'Reconnecting in 2 s (attempt 1 of 3)')
    assert.equal(phaseLabel(waiting, 99999, 3), 'Reconnecting in 0 s (attempt 1 of 3)')
    assert.equal(phaseLabel(run([{ type: 'retry' }], policy, waiting), 0, 3), 'Reconnecting (attempt 1 of 3)')
    assert.equal(phaseLabel(run([{ type: 'start' }, denied()]), 0, 3), 'Error')
    assert.equal(phaseBadgeClass('on'), 'text-bg-success')
    assert.equal(phaseBadgeClass('error'), 'text-bg-danger')
})

test('log lines are plain, bounded text', () => {
    assert.equal(sanitizeLogLine('\x1b[30;47m SSH \x1b[0m Host key\r\n fingerprint\x07'), 'SSH  Host key  fingerprint')
    assert.equal(sanitizeLogLine('\x1b]0;title\x07banner'), 'banner')
    assert.equal(sanitizeLogLine('a\x00b\x9bc'), 'a b c')
    assert.equal(sanitizeLogLine('x'.repeat(5000)).length, 301)
    assert.equal(sanitizeLogLine('   '), '')
    let log: string[] = []
    for (let i = 0; i < 100; i++) {
        log = appendLog(log, `line ${i}`)
    }
    assert.equal(log.length, 40)
    assert.equal(log[39], 'line 99')
    assert.equal(appendLog(log, '\x1b[0m'), log)
})
