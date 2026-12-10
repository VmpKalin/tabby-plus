import { CancelSignal, TransferCancelled } from '../queue/transferQueue'

interface Subscribable<T> {
    subscribe: (observer: { next?: (value: T) => void, complete?: () => void, error?: (error: unknown) => void }) => { unsubscribe: () => void }
}

/** The part of russh's Channel that running a command needs */
export interface ExecChannel {
    data$: Subscribable<Uint8Array>
    closed$: Subscribable<void>
    close: () => Promise<void>
}

/**
 * Streams the stdout of a command already started on `channel` and resolves once the channel
 * has closed. russh does not report the exit status, so callers have to judge the result by
 * the output. A dropped connection ends the stream like a normal close: check the byte count.
 */
export function drainExecChannel (channel: ExecChannel, onData: (chunk: Uint8Array) => void, signal?: CancelSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        let settled = false
        const subscriptions: { unsubscribe: () => void }[] = []
        let unregister: (() => void)|undefined = undefined
        const settle = (error?: unknown): void => {
            if (settled) {
                return
            }
            settled = true
            unregister?.()
            // Unsubscribing synchronously inside a subscriber's own callback is fine for rxjs
            for (const subscription of subscriptions) {
                subscription.unsubscribe()
            }
            if (error === undefined) {
                resolve()
            } else {
                reject(error)
            }
        }
        subscriptions.push(channel.data$.subscribe({
            next: chunk => {
                if (!settled) {
                    onData(chunk)
                }
            },
            error: error => settle(error),
        }))
        subscriptions.push(channel.closed$.subscribe({
            next: () => settle(),
            complete: () => settle(),
            error: error => settle(error),
        }))
        unregister = signal?.onCancel(() => {
            channel.close().catch(() => null)
            settle(new TransferCancelled())
        })
        if (settled) {
            // The channel had already closed when we subscribed
            unregister?.()
        }
    })
}
