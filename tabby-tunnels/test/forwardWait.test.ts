import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { waitForForward } from '../src/model/forwardWait'
import { INITIAL_STATE, ReconnectPolicy, connectionLostFailure, nextTunnelState } from '../src/model/state'

/** Stands in for tabby-ssh's ForwardStats */
class Stats {
    state = 'starting'
    listeners = new Set<() => void>()
    changed$ = {
        subscribe: (next: () => void) => {
            this.listeners.add(next)
            return { unsubscribe: () => this.listeners.delete(next) }
        },
    }

    set (state: string) {
        this.state = state
        for (const listener of [...this.listeners]) {
            listener()
        }
    }
}

test('a forward that has settled already answers at once', async () => {
    for (const state of ['listening', 'error', 'stopped']) {
        const stats = new Stats()
        stats.state = state
        assert.equal(await waitForForward(stats, 10000), state)
        assert.equal(stats.listeners.size, 0)
    }
})

test('a starting forward is waited for until it listens', async () => {
    const stats = new Stats()
    const waiting = waitForForward(stats, 10000)
    assert.equal(stats.listeners.size, 1)
    stats.set('starting')
    stats.set('listening')
    assert.equal(await waiting, 'listening')
    assert.equal(stats.listeners.size, 0, 'unsubscribed')
})

test('a starting forward that fails or is stopped ends the wait', async () => {
    for (const state of ['error', 'stopped']) {
        const stats = new Stats()
        const waiting = waitForForward(stats, 10000)
        stats.set(state)
        assert.equal(await waiting, state)
    }
})

test('the wait is bounded', async () => {
    const stats = new Stats()
    assert.equal(await waitForForward(stats, 20), 'timeout')
    assert.equal(stats.listeners.size, 0)
    stats.set('listening')
})

test('a dropped connection is a retryable failure with a readable reason', () => {
    const lost = connectionLostFailure('staging-bastion')
    assert.equal(lost.retryable, true)
    assert.equal(lost.message, 'The SSH connection to staging-bastion was lost.')
    assert.equal(connectionLostFailure('').message, 'The SSH connection was lost.')

    const policy: ReconnectPolicy = { enabled: true, maxAttempts: 3, baseDelayMs: 2000, maxDelayMs: 10000 }
    let state = nextTunnelState(INITIAL_STATE, { type: 'start' }, policy)
    state = nextTunnelState(state, { type: 'connected' }, policy)
    state = nextTunnelState(state, { type: 'failed', ...lost, now: 0 }, policy)
    assert.deepEqual([state.phase, state.attempt, state.retryAt], ['waiting', 1, 2000])
})
