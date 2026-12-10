import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TransferQueue, TransferCancelled, TransferSkipped, RunContext, TransferJob, CancelSignal } from '../src/queue/transferQueue.ts'
import { SpeedMeter, estimateSeconds, formatDuration } from '../src/queue/speed.ts'

interface Control {
    job: TransferJob<string>
    context: RunContext
    resolve: () => void
    reject: (error: unknown) => void
}

/** A queue whose jobs finish only when the test says so */
function harness (concurrency = 2) {
    const started: Control[] = []
    let clock = 0
    let changes = 0
    const queue = new TransferQueue<string>((job, context) => new Promise<void>((resolve, reject) => {
        started.push({ job, context, resolve, reject })
        // What a real runner does: unwind when cancelled
        context.signal.onCancel(() => reject(new TransferCancelled()))
    }), { concurrency, now: () => clock, onChange: () => changes++ })
    const add = (...names: string[]) => queue.add(names.map(name => ({ name, size: 100, payload: name })))
    const control = (name: string): Control => {
        const found = [...started].reverse().find(x => x.job.name === name)
        assert.ok(found, `${name} was not started`)
        return found
    }
    return { queue, started, add, control, tick: (ms: number) => { clock += ms }, changes: () => changes }
}

const settle = () => new Promise(resolve => setImmediate(resolve))
const states = (queue: TransferQueue<string>) => queue.jobs.map(x => `${x.name}:${x.state}`).join(' ')

describe('TransferQueue', () => {
    it('runs at most `concurrency` jobs, in the order they were added', async () => {
        const h = harness(2)
        h.add('a', 'b', 'c', 'd')
        assert.equal(states(h.queue), 'a:active b:active c:queued d:queued')
        h.control('a').resolve()
        await settle()
        assert.equal(states(h.queue), 'a:done b:active c:active d:queued')
        h.control('c').resolve()
        h.control('b').resolve()
        await settle()
        assert.equal(states(h.queue), 'a:done b:done c:done d:active')
        assert.deepEqual(h.started.map(x => x.job.name), ['a', 'b', 'c', 'd'])
    })

    it('marks a job failed with the error text and carries on with the next one', async () => {
        const h = harness(1)
        h.add('a', 'b')
        h.control('a').reject(new Error('disk full'))
        await settle()
        assert.equal(states(h.queue), 'a:failed b:active')
        assert.equal(h.queue.jobs[0].error, 'disk full')
    })

    it('uses describeError for the stored error', async () => {
        const queue = new TransferQueue<string>(async () => { throw new Error('raw') }, { describeError: () => 'readable' })
        queue.add([{ name: 'a', size: 1, payload: 'a' }])
        await queue.whenIdle()
        assert.equal(queue.jobs[0].error, 'readable')
    })

    it('a runner that throws synchronously fails only its own job', async () => {
        const queue = new TransferQueue<string>(job => {
            if (job.name === 'a') {
                throw new Error('boom')
            }
            return Promise.resolve()
        })
        queue.add([{ name: 'a', size: 1, payload: 'a' }, { name: 'b', size: 1, payload: 'b' }])
        await queue.whenIdle()
        assert.equal(states(queue), 'a:failed b:done')
    })

    it('cancels a queued job without ever starting it', async () => {
        const h = harness(1)
        const [, b] = h.add('a', 'b', 'c')
        h.queue.cancel(b.id)
        h.control('a').resolve()
        await settle()
        assert.equal(states(h.queue), 'a:done b:cancelled c:active')
        assert.deepEqual(h.started.map(x => x.job.name), ['a', 'c'])
    })

    it('cancels an active job through its signal and frees the slot once the runner has unwound', async () => {
        const h = harness(1)
        const [a] = h.add('a', 'b')
        h.queue.cancel(a.id)
        assert.equal(h.control('a').context.signal.cancelled, true)
        assert.equal(states(h.queue), 'a:cancelled b:queued', 'the slot is held until the runner returns')
        await settle()
        assert.equal(states(h.queue), 'a:cancelled b:active')
    })

    it('keeps a cancelled job cancelled even when its runner resolves normally afterwards', async () => {
        const started: (() => void)[] = []
        const queue = new TransferQueue<string>(() => new Promise<void>(resolve => started.push(resolve)), { concurrency: 1 })
        const [a] = queue.add([{ name: 'a', size: 1, payload: 'a' }])
        queue.cancel(a.id)
        started[0]()
        await queue.whenIdle()
        assert.equal(a.state, 'cancelled')
    })

    it('does not restart a retried job while its cancelled run is still unwinding', async () => {
        const runs: { resolve: () => void, signal: CancelSignal }[] = []
        const queue = new TransferQueue<string>((_job, context) => new Promise<void>(resolve => runs.push({ resolve, signal: context.signal })), { concurrency: 2 })
        const [a] = queue.add([{ name: 'a', size: 1, payload: 'a' }])
        queue.cancel(a.id)
        queue.retry(a.id)
        assert.equal(a.state, 'queued')
        assert.equal(runs.length, 1, 'the old run still has the file open')
        runs[0].resolve()
        await settle()
        assert.equal(a.state, 'active')
        assert.equal(runs.length, 2)
        assert.equal(a.attempts, 2)
        runs[1].resolve()
        await queue.whenIdle()
        assert.equal(a.state, 'done')
    })

    it('cancelAll stops queued and active jobs and leaves finished ones alone', async () => {
        const h = harness(1)
        h.add('a', 'b', 'c')
        h.control('a').resolve()
        await settle()
        h.queue.cancelAll()
        await h.queue.whenIdle()
        assert.equal(states(h.queue), 'a:done b:cancelled c:cancelled')
    })

    it('retries a failed job from the start', async () => {
        const h = harness(1)
        const [a] = h.add('a')
        h.control('a').context.progress(40)
        h.control('a').reject(new Error('lost'))
        await settle()
        assert.equal(a.state, 'failed')
        h.queue.retry(a.id)
        assert.equal(a.state, 'active')
        assert.equal(a.transferred, 0)
        assert.equal(a.error, undefined)
        assert.equal(a.attempts, 2)
        h.control('a').resolve()
        await settle()
        assert.equal(a.state, 'done')
    })

    it('retryFailed requeues failed jobs only', async () => {
        const h = harness(3)
        const [a, b, c] = h.add('a', 'b', 'c')
        h.control('a').reject(new Error('x'))
        h.queue.cancel(b.id)
        h.control('c').resolve()
        await settle()
        h.queue.retryFailed()
        assert.equal(states(h.queue), 'a:active b:cancelled c:done')
        h.queue.retry(b.id)
        assert.equal(b.state, 'active', 'a single cancelled job can still be retried by hand')
        assert.equal(a.attempts, 2)
        assert.equal(c.attempts, 1)
    })

    it('retry does nothing for jobs that are running or done', async () => {
        const h = harness(1)
        const [a] = h.add('a')
        h.queue.retry(a.id)
        assert.equal(a.attempts, 1)
        h.control('a').resolve()
        await settle()
        h.queue.retry(a.id)
        assert.equal(a.state, 'done')
    })

    it('a runner can end a job as skipped', async () => {
        const queue = new TransferQueue<string>(async () => { throw new TransferSkipped() })
        const [a] = queue.add([{ name: 'a', size: 10, payload: 'a' }])
        await queue.whenIdle()
        assert.equal(a.state, 'skipped')
        assert.equal(queue.stats().totalBytes, 0, 'skipped jobs do not count towards the total')
    })

    it('a runner can end a job as cancelled (dismissed dialog) without the queue having cancelled it', async () => {
        const queue = new TransferQueue<string>(async () => { throw new TransferCancelled() })
        const [a] = queue.add([{ name: 'a', size: 10, payload: 'a' }])
        await queue.whenIdle()
        assert.equal(a.state, 'cancelled')
    })

    it('clearFinished keeps only queued and active jobs', async () => {
        const h = harness(1)
        h.add('a', 'b', 'c')
        h.control('a').resolve()
        await settle()
        h.queue.clearFinished()
        assert.equal(states(h.queue), 'b:active c:queued')
    })

    it('pause holds back queued jobs, resume starts them', async () => {
        const h = harness(1)
        h.queue.pause()
        h.add('a')
        assert.equal(states(h.queue), 'a:queued')
        assert.equal(h.queue.busy, false)
        h.queue.resume()
        assert.equal(states(h.queue), 'a:active')
    })

    it('raising the concurrency starts more jobs at once', () => {
        const h = harness(1)
        h.add('a', 'b', 'c')
        h.queue.setConcurrency(3)
        assert.equal(h.queue.activeCount, 3)
        h.queue.setConcurrency(0)
        assert.equal(h.queue.activeCount, 3, 'never below one, and running jobs are not stopped')
    })

    it('reports per-job and total progress, speed and ETA', async () => {
        const h = harness(2)
        const [a, b] = h.add('a', 'b', 'c')
        h.control('a').context.setSize(1000)
        h.control('a').context.progress(0)
        h.tick(1000)
        h.control('a').context.progress(200)
        h.control('b').context.progress(50)
        h.tick(1000)
        h.control('a').context.progress(400)
        h.control('b').context.progress(100)
        const stats = h.queue.stats()
        assert.equal(stats.totalBytes, 1200)
        assert.equal(stats.transferredBytes, 500)
        assert.equal(a.speed, 200)
        assert.equal(b.speed, 50)
        assert.equal(stats.speed, 250)
        // 600 left on a, 0 on b, 100 on c
        assert.equal(stats.eta, Math.ceil(700 / 250))
        assert.equal(stats.pending, 3)
        assert.deepEqual(stats.counts, { queued: 1, active: 2, done: 0, failed: 0, cancelled: 0, skipped: 0 })
    })

    it('bytes a resumed transfer found in place count as progress, not as speed', () => {
        const h = harness(1)
        const [a] = h.add('a')
        h.control('a').context.setSize(1000)
        h.control('a').context.resumedFrom(600)
        h.tick(1000)
        h.control('a').context.progress(700)
        const stats = h.queue.stats()
        assert.equal(a.transferred, 700)
        assert.equal(stats.speed, 100)
        assert.equal(stats.eta, 3)
    })

    it('counts a finished job as fully transferred and ignores progress from a cancelled run', async () => {
        const h = harness(2)
        const [a, b] = h.add('a', 'b')
        h.control('a').resolve()
        h.queue.cancel(b.id)
        h.control('b').context.progress(99)
        h.control('b').context.setNote('late')
        await settle()
        assert.equal(a.transferred, 100)
        assert.equal(b.transferred, 0)
        assert.equal(b.note, undefined)
        assert.equal(h.queue.stats().eta, 0)
    })

    it('whenIdle resolves when the last job ends, and at once when there is nothing to do', async () => {
        const h = harness(1)
        await h.queue.whenIdle()
        h.add('a')
        let idle = false
        h.queue.whenIdle().then(() => { idle = true })
        await settle()
        assert.equal(idle, false)
        h.control('a').resolve()
        await settle()
        assert.equal(idle, true)
    })

    it('gets through a very large batch without slowing down as the list grows', async () => {
        const queue = new TransferQueue<number>(async () => undefined, { concurrency: 4 })
        const started = Date.now()
        queue.add(Array.from({ length: 200_000 }, (_, i) => ({ name: `f${i}`, size: 1, payload: i })))
        await queue.whenIdle()
        assert.equal(queue.stats().counts.done, 200_000)
        assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`)
        queue.clearFinished()
        assert.equal(queue.jobs.length, 0)
    })

    it('notifies onChange on state changes', async () => {
        const h = harness(1)
        const before = h.changes()
        h.add('a')
        assert.ok(h.changes() > before)
        const mid = h.changes()
        h.control('a').resolve()
        await settle()
        assert.ok(h.changes() > mid)
    })
})

describe('CancelSignal', () => {
    it('runs listeners once, also when registered after the fact', () => {
        const signal = new CancelSignal()
        let calls = 0
        signal.onCancel(() => calls++)
        const unregister = signal.onCancel(() => calls += 10)
        unregister()
        signal.cancel()
        signal.cancel()
        assert.equal(calls, 1)
        signal.onCancel(() => calls++)
        assert.equal(calls, 2)
        assert.throws(() => signal.throwIfCancelled(), TransferCancelled)
    })
})

describe('SpeedMeter', () => {
    it('averages over the window and forgets old samples', () => {
        const meter = new SpeedMeter(5000)
        assert.equal(meter.rate(0), 0)
        meter.add(1000, 0)
        assert.equal(meter.rate(100), 1000, 'less than a second of data is not extrapolated')
        meter.add(1000, 2000)
        assert.equal(meter.rate(2000), 1000)
        meter.add(3000, 4000)
        assert.equal(meter.rate(4000), 1250)
        assert.equal(meter.rate(8000), 600)
        assert.equal(meter.rate(20000), 0)
    })

    it('estimates and formats the time left', () => {
        assert.equal(estimateSeconds(0, 0), 0)
        assert.equal(estimateSeconds(100, 0), null)
        assert.equal(estimateSeconds(1001, 100), 11)
        assert.equal(formatDuration(null), '--:--')
        assert.equal(formatDuration(65), '01:05')
        assert.equal(formatDuration(3725), '1:02:05')
    })
})
