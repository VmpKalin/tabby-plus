import { SpeedMeter, estimateSeconds } from './speed'

export type JobState = 'queued'|'active'|'done'|'failed'|'cancelled'|'skipped'

/** Thrown by a runner (or by `CancelSignal.throwIfCancelled`) to end a job as cancelled */
export class TransferCancelled extends Error {
    constructor () {
        super('Cancelled')
        this.name = 'TransferCancelled'
    }
}

/** Thrown by a runner to end a job as skipped (e.g. the user chose "Skip" on a conflict) */
export class TransferSkipped extends Error {
    constructor (reason = 'Skipped') {
        super(reason)
        this.name = 'TransferSkipped'
    }
}

export class CancelSignal {
    cancelled = false
    private listeners: (() => void)[] = []

    cancel (): void {
        if (this.cancelled) {
            return
        }
        this.cancelled = true
        for (const listener of this.listeners.splice(0)) {
            try {
                listener()
            } catch {
                // A failing listener must not keep the others from hearing about it
            }
        }
    }

    /** Runs `listener` once on cancellation; returns a function that unregisters it */
    onCancel (listener: () => void): () => void {
        if (this.cancelled) {
            listener()
            return () => null
        }
        this.listeners.push(listener)
        return () => {
            this.listeners = this.listeners.filter(x => x !== listener)
        }
    }

    throwIfCancelled (): void {
        if (this.cancelled) {
            throw new TransferCancelled()
        }
    }
}

export interface TransferJob<T> {
    id: number
    name: string
    payload: T
    state: JobState
    /** Bytes expected in total; the runner may correct it once it has looked at the source */
    size: number
    /** Bytes in place so far, including what a resumed transfer found already there */
    transferred: number
    /** Bytes per second while active */
    speed: number
    /** Times this job has been started */
    attempts: number
    error?: string
    /** One-line remark from the runner: "resumed at 40%", "sha256 verified"... */
    note?: string
}

export interface RunContext {
    signal: CancelSignal
    /** Report the absolute number of bytes in place */
    progress: (transferred: number) => void
    /**
     * Bytes that were already there when a transfer resumed: they count as progress
     * but not towards the speed
     */
    resumedFrom: (bytes: number) => void
    setSize: (size: number) => void
    setNote: (note: string) => void
}

export type JobRunner<T> = (job: TransferJob<T>, context: RunContext) => Promise<void>

export interface NewJob<T> {
    name: string
    size: number
    payload: T
}

export interface QueueOptions {
    concurrency?: number
    now?: () => number
    /** Called after every state change (not on progress: poll `stats()` for that) */
    onChange?: () => void
    /** Turns what a runner threw into the text stored in `job.error` */
    describeError?: (error: unknown, job: TransferJob<any>) => string
}

export interface QueueStats {
    counts: Record<JobState, number>
    /** Jobs that are neither finished nor failed */
    pending: number
    totalBytes: number
    transferredBytes: number
    /** Bytes per second across all active jobs */
    speed: number
    /** Seconds until the queue is empty, null when unknown */
    eta: number|null
}

interface Running {
    signal: CancelSignal
    meter: SpeedMeter
}

/**
 * Runs transfer jobs a few at a time. It knows nothing about files: the work is done by the
 * injected `runner`, which makes the scheduling, cancellation and retry rules testable alone.
 */
export class TransferQueue<T> {
    jobs: TransferJob<T>[] = []
    paused = false
    private concurrency: number
    private now: () => number
    private running = new Map<number, Running>()
    private nextId = 1
    /** No job before this index is queued: keeps starting the next job cheap in a long list */
    private scanFrom = 0
    private idleWaiters: (() => void)[] = []

    constructor (private runner: JobRunner<T>, private options: QueueOptions = {}) {
        this.concurrency = Math.max(1, options.concurrency ?? 2)
        this.now = options.now ?? (() => Date.now())
    }

    get activeCount (): number {
        return this.running.size
    }

    get busy (): boolean {
        return this.running.size > 0 || !this.paused && this.jobs.some(x => x.state === 'queued')
    }

    add (items: NewJob<T>[]): TransferJob<T>[] {
        const added = items.map(item => ({
            id: this.nextId++,
            name: item.name,
            payload: item.payload,
            state: 'queued' as JobState,
            size: item.size,
            transferred: 0,
            speed: 0,
            attempts: 0,
        }))
        // Not push(...added): a folder can bring more jobs than a call can take arguments
        for (const job of added) {
            this.jobs.push(job)
        }
        this.changed()
        this.pump()
        return added
    }

    setConcurrency (concurrency: number): void {
        this.concurrency = Math.max(1, Math.floor(concurrency) || 1)
        this.pump()
    }

    /** Stops starting new jobs; the active ones run on */
    pause (): void {
        this.paused = true
        this.changed()
    }

    resume (): void {
        this.paused = false
        this.changed()
        this.pump()
    }

    cancel (id: number): void {
        const job = this.jobs.find(x => x.id === id)
        if (job) {
            this.cancelJob(job)
            this.changed()
            this.pump()
        }
    }

    cancelAll (): void {
        for (const job of this.jobs) {
            this.cancelJob(job)
        }
        this.changed()
        this.pump()
    }

    retry (id: number): void {
        const job = this.jobs.find(x => x.id === id)
        if (job && this.requeue(job)) {
            this.changed()
            this.pump()
        }
    }

    /** Requeues every failed job. Cancelled ones stay: the user stopped those on purpose */
    retryFailed (): void {
        let any = false
        for (const job of this.jobs) {
            if (job.state === 'failed') {
                any = this.requeue(job) || any
            }
        }
        if (any) {
            this.changed()
            this.pump()
        }
    }

    /** Drops done, skipped, cancelled and failed jobs from the list */
    clearFinished (): void {
        this.jobs = this.jobs.filter(x => x.state === 'queued' || x.state === 'active')
        this.scanFrom = 0
        this.changed()
    }

    stats (): QueueStats {
        const counts: Record<JobState, number> = { queued: 0, active: 0, done: 0, failed: 0, cancelled: 0, skipped: 0 }
        const now = this.now()
        let totalBytes = 0
        let transferredBytes = 0
        let remaining = 0
        let speed = 0
        for (const job of this.jobs) {
            counts[job.state]++
            if (job.state === 'skipped' || job.state === 'cancelled') {
                continue
            }
            totalBytes += job.size
            transferredBytes += job.state === 'done' ? job.size : Math.min(job.transferred, job.size)
            if (job.state === 'active') {
                job.speed = this.running.get(job.id)?.meter.rate(now) ?? 0
                speed += job.speed
            }
            if (job.state === 'active' || job.state === 'queued') {
                remaining += Math.max(0, job.size - job.transferred)
            }
        }
        const pending = counts.queued + counts.active
        return {
            counts,
            pending,
            totalBytes,
            transferredBytes,
            speed,
            eta: pending ? estimateSeconds(remaining, speed) : 0,
        }
    }

    /** Resolves when nothing is active and nothing can start */
    whenIdle (): Promise<void> {
        if (!this.busy) {
            return Promise.resolve()
        }
        return new Promise(resolve => this.idleWaiters.push(resolve))
    }

    private cancelJob (job: TransferJob<T>): void {
        if (job.state === 'queued') {
            job.state = 'cancelled'
        } else if (job.state === 'active') {
            // The state flips right away, but the run keeps its slot until the runner has
            // unwound: a retry must not start while the old run still has the file open
            job.state = 'cancelled'
            job.speed = 0
            this.running.get(job.id)?.signal.cancel()
        }
    }

    private requeue (job: TransferJob<T>): boolean {
        if (job.state !== 'failed' && job.state !== 'cancelled' && job.state !== 'skipped') {
            return false
        }
        job.state = 'queued'
        this.scanFrom = 0
        job.error = undefined
        job.note = undefined
        job.transferred = 0
        job.speed = 0
        return true
    }

    private pump (): void {
        if (!this.paused) {
            while (this.scanFrom < this.jobs.length && this.jobs[this.scanFrom].state !== 'queued') {
                this.scanFrom++
            }
            for (let i = this.scanFrom; i < this.jobs.length && this.running.size < this.concurrency; i++) {
                const job = this.jobs[i]
                if (job.state === 'queued' && !this.running.has(job.id)) {
                    this.start(job)
                }
            }
        }
        if (!this.busy) {
            for (const waiter of this.idleWaiters.splice(0)) {
                waiter()
            }
        }
    }

    private start (job: TransferJob<T>): void {
        const run: Running = { signal: new CancelSignal(), meter: new SpeedMeter() }
        run.meter.start(this.now())
        this.running.set(job.id, run)
        job.state = 'active'
        job.attempts++
        job.error = undefined
        const current = (): boolean => !run.signal.cancelled
        let last = 0
        const context: RunContext = {
            signal: run.signal,
            progress: transferred => {
                if (!current()) {
                    return
                }
                run.meter.add(transferred - last, this.now())
                last = transferred
                job.transferred = transferred
            },
            resumedFrom: bytes => {
                if (current()) {
                    last = bytes
                    job.transferred = bytes
                }
            },
            setSize: size => {
                if (current()) {
                    job.size = size
                }
            },
            setNote: note => {
                if (current()) {
                    job.note = note
                }
            },
        }
        this.changed()

        const finish = (state: JobState, error?: unknown): void => {
            this.running.delete(job.id)
            if (run.signal.cancelled) {
                // cancelJob() already set the state, and the job may have been requeued since
                this.changed()
                this.pump()
                return
            }
            job.speed = 0
            job.state = state
            if (job.state === 'done') {
                job.transferred = job.size
            } else if (job.state === 'failed') {
                job.error = this.options.describeError?.(error, job) ?? (error instanceof Error ? error.message : String(error))
            } else if (job.state === 'skipped' && error instanceof Error && error.message !== 'Skipped') {
                job.note = error.message
            }
            this.changed()
            this.pump()
        }

        // Wrapped so that a runner throwing synchronously fails its job like any other error
        const promise = (async () => this.runner(job, context))()
        promise.then(
            () => finish('done'),
            error => {
                if (error instanceof TransferCancelled) {
                    finish('cancelled')
                } else if (error instanceof TransferSkipped) {
                    finish('skipped', error)
                } else {
                    finish('failed', error)
                }
            },
        )
    }

    private changed (): void {
        this.options.onChange?.()
    }
}
