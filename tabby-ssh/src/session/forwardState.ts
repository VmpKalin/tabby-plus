// Pure module (unit-tested): runtime state and traffic counters of one port forward.
import { Observable, Subject } from 'rxjs'

export type ForwardState = 'stopped'|'starting'|'listening'|'error'
export type ForwardEvent = 'start'|'started'|'failed'|'stop'

/**
 * stopped/error --start--> starting --started--> listening
 * starting/listening --failed--> error (a listener can also fail after it started)
 * any --stop--> stopped
 * Anything else leaves the state unchanged.
 */
export function nextForwardState (state: ForwardState, event: ForwardEvent): ForwardState {
    switch (event) {
        case 'start':
            return state === 'stopped' || state === 'error' ? 'starting' : state
        case 'started':
            return state === 'starting' ? 'listening' : state
        case 'failed':
            return state === 'starting' || state === 'listening' ? 'error' : state
        case 'stop':
            return 'stopped'
    }
}

export interface ForwardTotals {
    connections: number
    bytesSent: number
    bytesReceived: number
}

export class ForwardStats implements ForwardTotals {
    state: ForwardState = 'stopped'
    /** Readable message for the `error` state */
    error: string|null = null
    /** Open connections right now */
    connections = 0
    /** Connections accepted since the forward was created */
    totalConnections = 0
    /** Bytes that went from the listening side into the tunnel */
    bytesSent = 0
    /** Bytes that came back out of the tunnel */
    bytesReceived = 0

    get changed$ (): Observable<void> { return this.changed }
    private changed = new Subject<void>()

    get canStart (): boolean {
        return this.state === 'stopped' || this.state === 'error'
    }

    get active (): boolean {
        return this.state === 'starting' || this.state === 'listening'
    }

    transition (event: ForwardEvent, error: string|null = null): ForwardState {
        const next = nextForwardState(this.state, event)
        if (next !== this.state || event === 'failed') {
            this.state = next
            this.error = next === 'error' ? error ?? this.error : null
            if (next === 'stopped' || next === 'error') {
                // Their sockets are being closed; late close events must not go negative.
                this.connections = 0
            }
            this.changed.next()
        }
        return this.state
    }

    connectionOpened (): void {
        this.connections++
        this.totalConnections++
        this.changed.next()
    }

    connectionClosed (): void {
        if (this.connections > 0) {
            this.connections--
            this.changed.next()
        }
    }

    addSent (bytes: number): void {
        if (bytes > 0) {
            this.bytesSent += bytes
            this.changed.next()
        }
    }

    addReceived (bytes: number): void {
        if (bytes > 0) {
            this.bytesReceived += bytes
            this.changed.next()
        }
    }
}

export function aggregateForwardStats (list: readonly ForwardTotals[]): ForwardTotals {
    const total: ForwardTotals = { connections: 0, bytesSent: 0, bytesReceived: 0 }
    for (const item of list) {
        total.connections += item.connections
        total.bytesSent += item.bytesSent
        total.bytesReceived += item.bytesReceived
    }
    return total
}

/** Two forwards that cannot run side by side in one session. */
export function sameForwardBinding (
    a: { type: string, host: string, port: number },
    b: { type: string, host: string, port: number },
): boolean {
    const side = (type: string) => type === 'Remote' ? 'remote' : 'local'
    return side(a.type) === side(b.type) && a.host === b.host && Number(a.port) === Number(b.port) && Number(a.port) !== 0
}
