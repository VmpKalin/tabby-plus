import assert from 'node:assert/strict'
import test from 'node:test'
import { type ForwardState, ForwardStats, aggregateForwardStats, nextForwardState, sameForwardBinding } from '../src/session/forwardState.ts'

test('state transitions', () => {
    const table: [ForwardState, Parameters<typeof nextForwardState>[1], ForwardState][] = [
        ['stopped', 'start', 'starting'],
        ['error', 'start', 'starting'],
        ['starting', 'start', 'starting'],
        ['listening', 'start', 'listening'],
        ['starting', 'started', 'listening'],
        // A late "started" must not revive a forward that was stopped meanwhile
        ['stopped', 'started', 'stopped'],
        ['error', 'started', 'error'],
        ['starting', 'failed', 'error'],
        // Listener errors after startup
        ['listening', 'failed', 'error'],
        ['stopped', 'failed', 'stopped'],
        ['starting', 'stop', 'stopped'],
        ['listening', 'stop', 'stopped'],
        ['error', 'stop', 'stopped'],
        ['stopped', 'stop', 'stopped'],
    ]
    for (const [from, event, to] of table) {
        assert.equal(nextForwardState(from, event), to, `${from} --${event}-->`)
    }
})

test('stats follow a start / fail / retry / stop life cycle', () => {
    const stats = new ForwardStats()
    let changes = 0
    stats.changed$.subscribe(() => changes++)

    assert.equal(stats.canStart, true)
    assert.equal(stats.active, false)
    stats.transition('start')
    assert.equal(stats.state, 'starting')
    assert.equal(stats.canStart, false)
    assert.equal(stats.active, true)

    stats.transition('failed', 'Local port 8080 is already in use by another program.')
    assert.equal(stats.state, 'error')
    assert.equal(stats.error, 'Local port 8080 is already in use by another program.')
    assert.equal(stats.canStart, true)

    stats.transition('start')
    assert.equal(stats.error, null)
    stats.transition('started')
    assert.equal(stats.state, 'listening')

    stats.transition('stop')
    assert.equal(stats.state, 'stopped')
    assert.equal(stats.error, null)
    assert.equal(changes, 5)

    // No change, no notification
    stats.transition('stop')
    stats.transition('started')
    assert.equal(changes, 5)
})

test('counts bytes and connections', () => {
    const stats = new ForwardStats()
    let changes = 0
    stats.changed$.subscribe(() => changes++)
    stats.transition('start')
    stats.transition('started')

    stats.connectionOpened()
    stats.connectionOpened()
    stats.addSent(100)
    stats.addSent(23)
    stats.addReceived(4096)
    stats.addSent(0)
    stats.addReceived(-5)
    assert.equal(stats.connections, 2)
    assert.equal(stats.totalConnections, 2)
    assert.equal(stats.bytesSent, 123)
    assert.equal(stats.bytesReceived, 4096)

    stats.connectionClosed()
    assert.equal(stats.connections, 1)
    assert.equal(stats.totalConnections, 2)
    assert.equal(changes, 8)

    // Stopping closes the connections; their late close events must not drive the count below zero
    stats.transition('stop')
    assert.equal(stats.connections, 0)
    stats.connectionClosed()
    stats.connectionClosed()
    assert.equal(stats.connections, 0)
    // Totals survive a stop/start cycle
    stats.transition('start')
    stats.transition('started')
    assert.equal(stats.bytesSent, 123)
    assert.equal(stats.totalConnections, 2)
})

test('aggregates several forwards', () => {
    const a = new ForwardStats(), b = new ForwardStats()
    a.connectionOpened()
    a.addSent(10)
    a.addReceived(1)
    b.connectionOpened()
    b.connectionOpened()
    b.addSent(5)
    b.addReceived(200)
    assert.deepEqual(aggregateForwardStats([a, b]), { connections: 3, bytesSent: 15, bytesReceived: 201 })
    assert.deepEqual(aggregateForwardStats([]), { connections: 0, bytesSent: 0, bytesReceived: 0 })
})

test('detects forwards that would bind the same port', () => {
    const local = { type: 'Local', host: '127.0.0.1', port: 8080 }
    assert.equal(sameForwardBinding(local, { ...local }), true)
    // A SOCKS forward listens locally too
    assert.equal(sameForwardBinding(local, { type: 'Dynamic', host: '127.0.0.1', port: 8080 }), true)
    assert.equal(sameForwardBinding(local, { type: 'Remote', host: '127.0.0.1', port: 8080 }), false)
    assert.equal(sameForwardBinding(local, { ...local, port: 8081 }), false)
    assert.equal(sameForwardBinding(local, { ...local, host: '0.0.0.0' }), false)
    // Port 0 asks the server for any free port: two of those never clash
    assert.equal(sameForwardBinding({ type: 'Remote', host: '127.0.0.1', port: 0 }, { type: 'Remote', host: '127.0.0.1', port: 0 }), false)
})
