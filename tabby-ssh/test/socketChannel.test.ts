import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createConnection, createServer, Socket } from 'node:net'
import { test } from 'node:test'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { Subject } from 'rxjs'
import { bridgeSocketToChannel } from '../src/session/socketChannel.ts'
import { ForwardStats } from '../src/session/forwardState.ts'

function channel () {
    return { data$: new Subject<Uint8Array>(), eof$: new Subject<void>(), closed$: new Subject<void>(),
        write: async (_data: Uint8Array) => undefined, eof: async () => undefined, close: async () => undefined }
}

async function connected () {
    const server = createServer({ allowHalfOpen: true })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port
    const accepted = once(server, 'connection')
    const client = createConnection(port, '127.0.0.1')
    const connecting = once(client, 'connect')
    const [socket] = await accepted as [Socket]
    await connecting
    let closed = false
    return { client, socket, async close () {
        if (closed) {
            return
        }
        closed = true
        client.destroy()
        socket.destroy()
        await new Promise<void>(resolve => server.close(() => resolve()))
    } }
}

// Poll for a state instead of sleeping a fixed time, so a slow runner only delays the test.
async function waitFor (condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 5000
    while (!condition()) {
        if (Date.now() > deadline) {
            throw new Error(`Timed out waiting for ${what}`)
        }
        await setTimeout(5)
    }
}

test('serializes asynchronous writes and sends EOF after the final write', { timeout: 10000 }, async t => {
    const pair = await connected(), remote = channel(), owner = new Subject<void>()
    t.after(async () => { owner.next(); await pair.close() })
    const received: Buffer[] = [], errors: unknown[] = []
    let release: () => void = () => undefined
    const blocked = new Promise<void>(resolve => { release = resolve })
    let writing: () => void = () => undefined
    const firstWrite = new Promise<void>(resolve => { writing = resolve })
    let active = 0, maxActive = 0, eofBytes = 0
    remote.write = async data => {
        active++
        maxActive = Math.max(maxActive, active)
        writing()
        await blocked
        received.push(Buffer.from(data))
        active--
    }
    let eof: () => void = () => undefined
    const ended = new Promise<void>(resolve => { eof = resolve })
    remote.eof = async () => { eofBytes = Buffer.concat(received).length; eof() }
    bridgeSocketToChannel(remote, pair.socket, { error: (...args) => errors.push(args) }, 'test', owner)
    try {
        pair.client.write('first')
        await firstWrite
        pair.client.end('second')
        // The paused socket still reads ahead, so the second chunk lands in its buffer without a data event.
        await waitFor(() => pair.socket.bytesRead >= 'firstsecond'.length, 'the second chunk to arrive')
        assert.equal(active, 1)
        assert.equal(pair.socket.isPaused(), true)
        release()
        await ended
        assert.equal(maxActive, 1)
        assert.equal(Buffer.concat(received).toString(), 'firstsecond')
        assert.equal(eofBytes, 11)
        assert.deepEqual(errors, [])
    } finally { release(); owner.next(); await pair.close() }
})

test('flushes buffered channel output before destroying a closed connection', { timeout: 10000 }, async t => {
    const pair = await connected(), remote = channel(), owner = new Subject<void>()
    t.after(async () => { owner.next(); await pair.close() })
    const errors: unknown[] = [], received: Buffer[] = []
    bridgeSocketToChannel(remote, pair.socket, { error: (...args) => errors.push(args) }, 'test', owner)
    pair.client.on('data', data => received.push(data))
    pair.client.pause()
    const ended = once(pair.client, 'end')
    try {
        const expected = Buffer.alloc(8 * 1024 * 1024, 42)
        for (let offset = 0; offset < expected.length; offset += 65536) {
            remote.data$.next(expected.subarray(offset, offset + 65536))
        }
        assert.ok(pair.socket.writableLength > 0)
        remote.eof$.next()
        remote.closed$.next()
        // Output must keep draining into the paused peer after the channel closed.
        await waitFor(() => pair.client.bytesRead > 0, 'output to flow after the channel closed')
        pair.client.resume()
        await ended
        assert.deepEqual(Buffer.concat(received), expected)
        assert.deepEqual(errors, [])
    } finally { owner.next(); await pair.close() }
})

test('handles an asynchronous write failure and releases channel observers', { timeout: 10000 }, async t => {
    const pair = await connected(), remote = channel(), owner = new Subject<void>()
    t.after(async () => { owner.next(); await pair.close() })
    const errors: unknown[] = []
    remote.write = async () => { throw new Error('native write failed') }
    bridgeSocketToChannel(remote, pair.socket, { error: (...args) => errors.push(args) }, 'test', owner)
    try {
        const closed = once(pair.socket, 'close')
        pair.client.write('data')
        await closed
        assert.match(JSON.stringify(errors.map(String)), /native write failed/)
        assert.equal(remote.data$.observers.length, 0)
        assert.equal(remote.eof$.observers.length, 0)
        assert.equal(remote.closed$.observers.length, 0)
        assert.equal(owner.observers.length, 0)
    } finally { owner.next(); await pair.close() }
})

test('ignores late data after EOF and cancels pending writes on session teardown', { timeout: 10000 }, async t => {
    const pair = await connected(), remote = channel(), owner = new Subject<void>()
    t.after(async () => { owner.next(); await pair.close() })
    const errors: unknown[] = []
    let closeCalls = 0, eofCalls = 0, release: () => void = () => undefined
    const blocked = new Promise<void>(resolve => { release = resolve })
    let writing: () => void = () => undefined
    const pendingWrite = new Promise<void>(resolve => { writing = resolve })
    remote.write = async () => { writing(); await blocked }
    remote.close = async () => { closeCalls++ }
    remote.eof = async () => { eofCalls++ }
    bridgeSocketToChannel(remote, pair.socket, { error: (...args) => errors.push(args) }, 'test', owner)
    try {
        pair.client.write('data')
        await pendingWrite
        remote.eof$.next()
        remote.data$.next(Buffer.from('late'))
        owner.next()
        const closed = pair.socket.destroyed ? Promise.resolve() : once(pair.socket, 'close')
        await closed
        release()
        await setImmediate()
        assert.equal(closeCalls, 0)
        assert.equal(eofCalls, 0)
        assert.deepEqual(errors, [])
        assert.equal(remote.data$.observers.length, 0)
    } finally { release(); await pair.close() }
})

test('counts bytes in both directions and the open connection', { timeout: 10000 }, async t => {
    const pair = await connected(), remote = channel(), owner = new Subject<void>()
    t.after(async () => { owner.next(); await pair.close() })
    const stats = new ForwardStats()
    const errors: unknown[] = []
    const received: Buffer[] = []
    pair.client.on('data', data => received.push(data))
    bridgeSocketToChannel(remote, pair.socket, { error: (...args) => errors.push(args) }, 'test', owner, stats)
    try {
        assert.equal(stats.connections, 1)
        assert.equal(stats.totalConnections, 1)

        pair.client.write('hello')
        await waitFor(() => stats.bytesSent === 5, 'sent bytes to be counted')
        pair.client.write(Buffer.alloc(1000))
        await waitFor(() => stats.bytesSent === 1005, 'more sent bytes to be counted')

        remote.data$.next(Buffer.from('response'))
        remote.data$.next(new Uint8Array(92))
        assert.equal(stats.bytesReceived, 100)
        await waitFor(() => Buffer.concat(received).length === 100, 'the response to arrive')

        const closed = once(pair.socket, 'close')
        pair.client.end()
        // The local side is half-closed until the remote end closes the channel too.
        remote.eof$.next()
        remote.closed$.next()
        await closed
        assert.equal(stats.connections, 0)
        assert.equal(stats.totalConnections, 1)
        // Late channel data after the socket is gone is not counted
        remote.data$.next(Buffer.from('late'))
        assert.equal(stats.bytesReceived, 100)
        assert.deepEqual(errors, [])
    } finally { owner.next(); await pair.close() }
})

test('does not count bytes of a write that failed', { timeout: 10000 }, async t => {
    const pair = await connected(), remote = channel(), owner = new Subject<void>()
    t.after(async () => { owner.next(); await pair.close() })
    const stats = new ForwardStats()
    remote.write = async () => { throw new Error('native write failed') }
    bridgeSocketToChannel(remote, pair.socket, { error: () => undefined }, 'test', owner, stats)
    try {
        const closed = once(pair.socket, 'close')
        pair.client.write('data')
        await closed
        assert.equal(stats.bytesSent, 0)
        assert.equal(stats.connections, 0)
    } finally { owner.next(); await pair.close() }
})

test('stopping the forward closes the connection and uncounts it exactly once', { timeout: 10000 }, async t => {
    const pair = await connected(), remote = channel(), stop = new Subject<void>()
    t.after(async () => { stop.next(); await pair.close() })
    const stats = new ForwardStats()
    let closedEvents = 0
    const original = stats.connectionClosed.bind(stats)
    stats.connectionClosed = () => { closedEvents++; original() }
    bridgeSocketToChannel(remote, pair.socket, { error: () => undefined }, 'test', stop, stats)
    try {
        assert.equal(stats.connections, 1)
        const closed = once(pair.socket, 'close')
        const clientClosed = once(pair.client, 'close')
        stop.next()
        await closed
        await clientClosed
        await setImmediate()
        assert.equal(pair.socket.destroyed, true)
        assert.equal(stats.connections, 0)
        assert.equal(closedEvents, 1)
    } finally { await pair.close() }
})
