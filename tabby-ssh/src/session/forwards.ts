import socksv5 from '@luminati-io/socksv5'
import { Server, Socket, createServer } from 'net'
import { Observable, Subject } from 'rxjs'

import { ForwardedPortConfig, PortForwardType } from '../api'
import { ForwardStats } from './forwardState'

export class ForwardedPort implements ForwardedPortConfig {
    type: PortForwardType
    host = '127.0.0.1'
    port: number
    targetAddress: string
    targetPort: number
    description: string

    /** Added at runtime in the Ports panel, not configured in the profile */
    adHoc = false
    /** For remote forwards: the port the server actually listens on (differs when 0 was requested) */
    boundPort: number|null = null
    readonly stats = new ForwardStats()

    /** Fires when the forward is stopped, so its open connections get closed too */
    get stopped$ (): Observable<void> { return this.stopped }
    private stopped = new Subject<void>()

    private listener: Server|null = null
    private sockets = new Set<Socket>()

    /**
     * @param onRuntimeError called when the listener fails after it had started
     */
    async startLocalListener (
        callback: (accept: () => Socket|undefined, reject: () => void, sourceAddress: string|null, sourcePort: number|null, targetAddress: string, targetPort: number) => void,
        onRuntimeError?: (error: Error) => void,
    ): Promise<void> {
        this.closeListener()
        // eslint-disable-next-line @typescript-eslint/init-declarations
        let listener: Server
        // eslint-disable-next-line @typescript-eslint/init-declarations
        let netServer: Server|undefined
        if (this.type === PortForwardType.Local) {
            listener = netServer = createServer(s => callback(
                () => s,
                () => s.destroy(),
                s.remoteAddress ?? null,
                s.remotePort ?? null,
                this.targetAddress,
                this.targetPort,
            ))
        } else if (this.type === PortForwardType.Dynamic) {
            listener = socksv5.createServer((info, acceptConnection, rejectConnection) => {
                callback(
                    () => acceptConnection(true),
                    () => rejectConnection(),
                    null,
                    null,
                    info.dstAddr,
                    info.dstPort,
                )
            }) as Server
            listener['useAuth'](socksv5.auth.None())
            // The SOCKS server wraps a plain net.Server and does not expose its sockets.
            netServer = listener['_srv']
        } else {
            throw new Error('Invalid forward type for a local listener')
        }
        this.listener = listener

        // server.close() only stops accepting; established connections have to be closed by hand.
        netServer?.on('connection', (socket: Socket) => {
            this.sockets.add(socket)
            socket.once('close', () => this.sockets.delete(socket))
        })

        return new Promise<void>((resolve, reject) => {
            let started = false
            listener.on('error', (error: Error) => {
                if (!started) {
                    if (this.listener === listener) {
                        this.listener = null
                    }
                    reject(error)
                } else if (this.listener === listener) {
                    onRuntimeError?.(error)
                }
            })
            listener.on('listening', () => {
                started = true
                resolve()
            })
            listener.listen(this.port, this.host)
        })
    }

    /** Stops listening and closes every connection that went through this forward. */
    stopLocalListener (): void {
        this.closeListener()
        this.signalStopped()
    }

    /** Tells bridged connections of this forward to close. */
    signalStopped (): void {
        this.stopped.next()
    }

    /** The plain settings of this forward, without runtime state. */
    toConfig (): ForwardedPortConfig {
        return {
            type: this.type,
            host: this.host,
            port: this.port,
            targetAddress: this.targetAddress,
            targetPort: this.targetPort,
            description: this.description,
        }
    }

    toString (): string {
        if (this.type === PortForwardType.Local) {
            return `(local) ${this.host}:${this.port} → (remote) ${this.targetAddress}:${this.targetPort}`
        } if (this.type === PortForwardType.Remote) {
            return `(remote) ${this.host}:${this.port} → (local) ${this.targetAddress}:${this.targetPort}`
        } else {
            return `(dynamic) ${this.host}:${this.port}`
        }
    }

    private closeListener (): void {
        const listener = this.listener
        this.listener = null
        if (listener) {
            try {
                listener.close()
            } catch {
                // Not listening any more
            }
        }
        for (const socket of this.sockets) {
            socket.destroy()
        }
        this.sockets.clear()
    }
}
