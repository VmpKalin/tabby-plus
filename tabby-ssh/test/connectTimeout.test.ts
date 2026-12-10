import assert from 'node:assert/strict'
import test from 'node:test'
import { ConnectDeadline } from '../src/session/connectTimeout.ts'

// A manual clock: timers fire only when the test advances it.
function fakeTimers () {
    let now = 0, nextId = 1
    const pending = new Map<number, { at: number, callback: () => void }>()
    return {
        setTimeout: (callback: () => void, ms: number) => {
            const id = nextId++
            pending.set(id, { at: now + ms, callback })
            return id
        },
        clearTimeout: (id: number) => { pending.delete(id) },
        advance (ms: number) {
            now += ms
            for (const [id, timer] of [...pending]) {
                if (timer.at <= now) {
                    pending.delete(id)
                    timer.callback()
                }
            }
        },
        get pending () { return pending.size },
    }
}

const timedOut = () => new Error('timed out')
const never = <T>() => new Promise<T>(() => undefined)
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

test('rejects when the deadline passes first', async () => {
    const timers = fakeTimers()
    const deadline = new ConnectDeadline(20000, timers)
    assert.equal(deadline.seconds, 20)
    const result = deadline.race(never<string>(), timedOut)
    timers.advance(19999)
    let settled = false
    result.catch(() => { settled = true })
    await tick()
    assert.equal(settled, false)
    timers.advance(1)
    await assert.rejects(result, /timed out/)
})

test('passes results and errors through and leaves no timer behind', async () => {
    const timers = fakeTimers()
    const deadline = new ConnectDeadline(20000, timers)
    assert.equal(await deadline.race(Promise.resolve('transport'), timedOut), 'transport')
    await assert.rejects(deadline.race(Promise.reject(new Error('Connection refused')), timedOut), /refused/)
    deadline.stop()
    assert.equal(timers.pending, 0)
    // Stopped: time passing no longer matters
    const late = deadline.race(never<string>(), timedOut)
    timers.advance(60000)
    let settled = false
    late.catch(() => { settled = true })
    await tick()
    assert.equal(settled, false)
})

test('the clock stands still while a prompt is open and restarts afterwards', async () => {
    const timers = fakeTimers()
    const deadline = new ConnectDeadline(20000, timers)
    const result = deadline.race(never<string>(), timedOut)
    let rejected = false
    result.catch(() => { rejected = true })

    timers.advance(15000)
    deadline.pause()
    // The user reads the host key fingerprint for five minutes
    timers.advance(300000)
    await tick()
    assert.equal(rejected, false)

    deadline.resume()
    timers.advance(19999)
    await tick()
    assert.equal(rejected, false)
    timers.advance(1)
    await tick()
    assert.equal(rejected, true)
})

test('nested pauses resume only when all are released', async () => {
    const timers = fakeTimers()
    const deadline = new ConnectDeadline(1000, timers)
    deadline.pause()
    deadline.pause()
    deadline.resume()
    assert.equal(timers.pending, 0)
    deadline.resume()
    assert.equal(timers.pending, 1)
    // An unbalanced resume is harmless
    deadline.resume()
    assert.equal(timers.pending, 1)
    deadline.stop()
})

test('a result that arrives after the deadline is handed back for cleanup', async () => {
    const timers = fakeTimers()
    const deadline = new ConnectDeadline(1000, timers)
    let resolveWork: (value: string) => void = () => undefined
    const work = new Promise<string>(resolve => { resolveWork = resolve })
    const late: string[] = []
    const result = deadline.race(work, timedOut, value => late.push(value))
    timers.advance(1000)
    await assert.rejects(result, /timed out/)
    resolveWork('client')
    await tick()
    assert.deepEqual(late, ['client'])

    // Once expired, later races fail immediately
    await assert.rejects(deadline.race(never<string>(), timedOut), /timed out/)
})

test('a zero timeout disables the deadline', async () => {
    const timers = fakeTimers()
    const deadline = new ConnectDeadline(0, timers)
    assert.equal(timers.pending, 0)
    assert.equal(await deadline.race(Promise.resolve(1), timedOut), 1)
})
