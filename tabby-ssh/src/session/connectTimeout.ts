// Pure module (unit-tested): a connect deadline that can be paused while the user
// is looking at a prompt.
//
// The native `connectionTimeoutSeconds` option also runs while the host key callback
// is waiting, so a user who reads the fingerprint for longer than the timeout would
// be disconnected. This timer is paused for the duration of such prompts instead.

// Parameter properties cannot be used here: the unit tests run this file with Node's type stripping.
/* eslint-disable @typescript-eslint/parameter-properties */

export const DEFAULT_CONNECT_TIMEOUT_MS = 20000

export interface TimerApi {
    setTimeout: (callback: () => void, ms: number) => unknown
    clearTimeout: (handle: any) => void
}

export class ConnectDeadline {
    private handle: unknown = null
    private pauses = 0
    private expired = false
    private finished = false
    private onExpire: (() => void)[] = []
    private ms: number
    private timers: TimerApi

    constructor (ms: number, timers: TimerApi = { setTimeout: (cb, t) => setTimeout(cb, t), clearTimeout: h => clearTimeout(h) }) {
        this.ms = ms
        this.timers = timers
        this.arm()
    }

    get seconds (): number {
        return Math.round(this.ms / 1000)
    }

    /** Stop the clock, e.g. while a host key prompt is open. Calls nest. */
    pause (): void {
        this.pauses++
        this.disarm()
    }

    /** Restart the clock with the full duration: the wait was the user's, not the server's. */
    resume (): void {
        this.pauses = Math.max(0, this.pauses - 1)
        if (this.pauses === 0) {
            this.arm()
        }
    }

    /** Call when connecting has finished either way. */
    stop (): void {
        this.finished = true
        this.disarm()
    }

    /**
     * Resolves or rejects with `work`, unless the deadline passes first: then it rejects
     * with `makeError()`. A result that arrives after that is handed to `onLate` so the
     * caller can release it (the native connect cannot be aborted).
     */
    race<T> (work: Promise<T>, makeError: () => Error, onLate?: (value: T) => void): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            let settled = false
            const expire = () => {
                if (!settled) {
                    settled = true
                    reject(makeError())
                }
            }
            if (this.expired) {
                expire()
            } else {
                this.onExpire.push(expire)
            }
            work.then(value => {
                if (settled) {
                    onLate?.(value)
                    return
                }
                settled = true
                resolve(value)
            }, error => {
                if (!settled) {
                    settled = true
                    reject(error)
                }
            })
        })
    }

    private arm (): void {
        this.disarm()
        if (this.finished || this.expired || this.ms <= 0) {
            return
        }
        this.handle = this.timers.setTimeout(() => {
            this.handle = null
            this.expired = true
            for (const callback of this.onExpire.splice(0)) {
                callback()
            }
        }, this.ms)
    }

    private disarm (): void {
        if (this.handle !== null) {
            this.timers.clearTimeout(this.handle)
            this.handle = null
        }
    }
}
