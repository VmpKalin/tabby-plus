import assert from 'node:assert/strict'
import test from 'node:test'
import {
    DEFAULT_RECONNECT_POLICY, ReconnectBackoff, ReconnectPolicy, backoffDelay, classifyDisconnectedKey, normalizeReconnectPolicy,
} from '../src/api/reconnectBackoff'

const policy: ReconnectPolicy = { ...DEFAULT_RECONNECT_POLICY, auto: true }
const noJitter = () => 0

test('delays double from the base and are capped', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => backoffDelay(n, policy, noJitter))
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000])
    // No overflow for absurd attempt numbers
    assert.equal(backoffDelay(5000, policy, noJitter), 60000)
    assert.equal(backoffDelay(0, policy, noJitter), 1000)
})

test('jitter only shortens a delay, by at most the configured fraction', () => {
    assert.equal(backoffDelay(3, policy, () => 0.5), 3600)
    assert.equal(backoffDelay(3, policy, () => 0.999999), 3200)
    assert.equal(backoffDelay(9, policy, () => 0.5), 54000)
    assert.equal(backoffDelay(3, { ...policy, jitter: 0 }, () => 0.9), 4000)
    // Out-of-range jitter is clamped instead of producing negative delays
    assert.equal(backoffDelay(1, { ...policy, jitter: 7 }, () => 0.5), 500)
})

test('the schedule is deterministic with an injected random source', () => {
    const sequence = [0.1, 0.9, 0.5]
    let i = 0
    const random = () => sequence[i++ % sequence.length]
    const backoff = new ReconnectBackoff()
    const seen = [backoff.next(policy, random), backoff.next(policy, random), backoff.next(policy, random)]
    assert.deepEqual(seen, [
        { attempt: 1, delayMs: 980 },
        { attempt: 2, delayMs: 1640 },
        { attempt: 3, delayMs: 3600 },
    ])
})

test('gives up after maxAttempts, never when it is 0', () => {
    const limited = { ...policy, maxAttempts: 2 }
    const backoff = new ReconnectBackoff()
    assert.equal(backoff.next(limited, noJitter)?.attempt, 1)
    assert.equal(backoff.next(limited, noJitter)?.attempt, 2)
    assert.equal(backoff.next(limited, noJitter), null)
    assert.equal(backoff.attempts, 2)

    const unlimited = new ReconnectBackoff()
    for (let n = 1; n <= 500; n++) {
        assert.equal(unlimited.next(policy, noJitter)?.attempt, n)
    }
})

test('a connection that stayed up resets the schedule, a short-lived one does not', () => {
    const backoff = new ReconnectBackoff()
    backoff.next(policy, noJitter)
    backoff.next(policy, noJitter)
    backoff.next(policy, noJitter)

    // Reconnected, but dropped again after 5 s: keep backing off
    backoff.onConnected(100000)
    backoff.onDisconnected(105000, policy)
    assert.deepEqual(backoff.next(policy, noJitter), { attempt: 4, delayMs: 8000 })

    // Stayed up for the stable period: start over
    backoff.onConnected(200000)
    backoff.onDisconnected(200000 + policy.stableAfterMs, policy)
    assert.deepEqual(backoff.next(policy, noJitter), { attempt: 1, delayMs: 1000 })

    // A disconnect without a preceding connect (failed attempt) changes nothing
    backoff.onDisconnected(900000, policy)
    assert.equal(backoff.next(policy, noJitter)?.attempt, 2)

    backoff.reset()
    assert.equal(backoff.attempts, 0)
})

test('config values are validated', () => {
    assert.deepEqual(normalizeReconnectPolicy(null, true), { ...DEFAULT_RECONNECT_POLICY, auto: true })
    assert.deepEqual(normalizeReconnectPolicy({ baseDelay: 2, maxDelay: 30, maxAttempts: 5, stableAfter: 10 }, false), {
        auto: false, baseDelayMs: 2000, maxDelayMs: 30000, maxAttempts: 5, jitter: 0.2, stableAfterMs: 10000,
    })
    // Garbage falls back to the defaults; the cap is never below the base delay
    const odd = normalizeReconnectPolicy({ baseDelay: 'x', maxDelay: -4, maxAttempts: 'many', stableAfter: NaN }, true)
    assert.deepEqual(odd, { ...DEFAULT_RECONNECT_POLICY, auto: true })
    assert.equal(normalizeReconnectPolicy({ baseDelay: 90, maxDelay: 5 }, true).maxDelayMs, 90000)
    assert.equal(normalizeReconnectPolicy({ baseDelay: '3', maxAttempts: 2.9 }, true).baseDelayMs, 3000)
    assert.equal(normalizeReconnectPolicy({ maxAttempts: 2.9 }, true).maxAttempts, 2)
})

test('only bare keys act in the disconnected state', () => {
    assert.equal(classifyDisconnectedKey('r'), 'reconnect')
    assert.equal(classifyDisconnectedKey('R'), 'reconnect')
    assert.equal(classifyDisconnectedKey('\r'), 'reconnect')
    assert.equal(classifyDisconnectedKey(Buffer.from('\r')), 'reconnect')
    assert.equal(classifyDisconnectedKey('\x03'), 'cancel')
    assert.equal(classifyDisconnectedKey(Buffer.from([0x1b])), 'cancel')

    // Arrow keys, focus reports and pasted text start with or contain these bytes but are not them
    assert.equal(classifyDisconnectedKey('\x1b[A'), null)
    assert.equal(classifyDisconnectedKey('\x1b[I'), null)
    assert.equal(classifyDisconnectedKey('\x1b[O'), null)
    assert.equal(classifyDisconnectedKey('rm -rf'), null)
    assert.equal(classifyDisconnectedKey(''), null)
})

test('the disconnected state can be left: close, edit, local terminal', () => {
    for (const key of ['q', 'Q', '\x04']) {
        assert.equal(classifyDisconnectedKey(key), 'close')
    }
    assert.equal(classifyDisconnectedKey('e'), 'edit')
    assert.equal(classifyDisconnectedKey('E'), 'edit')
    assert.equal(classifyDisconnectedKey('l'), 'local')
    assert.equal(classifyDisconnectedKey(Buffer.from('L')), 'local')
    // Other keys typed by hand get a hint; pasted text and escape sequences get nothing
    assert.equal(classifyDisconnectedKey('x'), 'other')
    assert.equal(classifyDisconnectedKey('\x7f'), 'other')
    assert.equal(classifyDisconnectedKey('ls -la'), null)
    assert.equal(classifyDisconnectedKey('\x1b[B'), null)
})
