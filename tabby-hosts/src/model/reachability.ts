import { connect } from 'net'

export interface ReachabilityTarget {
    id: string
    host: string
    port: number
}

/** Milliseconds until the port accepted a connection, or null if it did not */
export function probe (host: string, port: number, timeout: number): Promise<number|null> {
    return new Promise(resolve => {
        const started = Date.now()
        const socket = connect({ host, port })
        // Own timer: socket.setTimeout does not cover the name lookup
        const timer = setTimeout(() => socket.destroy(new Error('Timed out')), timeout)
        const finish = (result: number|null) => {
            clearTimeout(timer)
            socket.destroy()
            resolve(result)
        }
        socket.once('connect', () => finish(Date.now() - started))
        socket.once('error', () => finish(null))
    })
}

/** Probes the targets, `concurrency` at a time, reporting each one as it finishes */
export async function probeAll (
    targets: ReachabilityTarget[],
    report: (id: string, latency: number|null) => void,
    options: { concurrency?: number, timeout?: number, cancelled?: () => boolean, probe?: typeof probe } = {},
): Promise<void> {
    const queue = [...targets]
    const worker = async () => {
        while (queue.length && !options.cancelled?.()) {
            const target = queue.shift()!
            const latency = await (options.probe ?? probe)(target.host, target.port, options.timeout ?? 3000)
            if (!options.cancelled?.()) {
                report(target.id, latency)
            }
        }
    }
    await Promise.all(Array.from({ length: options.concurrency ?? 16 }, worker))
}
