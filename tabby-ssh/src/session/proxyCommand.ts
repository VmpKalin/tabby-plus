// Runs a profile's proxy command and hands its input and output to the SSH client.
//
// The native `SshTransport.newCommand` is not used: when the command ends before the
// handshake it often fails to notice, so the tab waits for the whole connect timeout. It
// also hides the command's error output and leaves the process running after a timeout.
// Here the command runs as an ordinary child process, bridged over a loopback socket that
// accepts a single connection.
//
// No imports from the rest of the plugin: unit-tested with Node's type stripping.
/* eslint-disable @typescript-eslint/parameter-properties */
import { spawn, type ChildProcess } from 'child_process'
import { createServer, type AddressInfo, type Server, type Socket } from 'net'

const MAX_LINES = 20
const MAX_LINE_LENGTH = 500
const KILL_DELAY_MS = 2000
const EXIT_GRACE_MS = 500

export interface ProxyCommandExit {
    code: number|null
    signal: string|null
    /** The command's error output says that logging in is what failed, so trying again cannot help */
    needsUser: boolean
}

/** Error output comes from another program: no control characters may reach the terminal */
export function cleanProxyOutput (line: string): string {
    // eslint-disable-next-line no-control-regex
    return line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f-\x9f]/g, '').trimEnd().slice(0, MAX_LINE_LENGTH)
}

export function isLoginProblem (line: string): boolean {
    return /permission denied|host key verification failed|too many authentication failures|remote host identification has changed/i.test(line)
}

/**
 * An `ssh` without a terminal does not skip password login: it sends empty passwords, up to
 * three per connection. The server counts them as failed logins and may ban the address
 * (fail2ban). So password logins are switched off, unless a helper program can answer.
 * Keys, the agent and the macOS keychain are not affected.
 */
export function withoutEmptyPasswords (program: string, args: string[], env: Record<string, string|undefined>): string[] {
    if (!/^ssh(\.exe)?$/i.test(program.split(/[\\/]/).pop()!) || env.SSH_ASKPASS) {
        return args
    }
    // First, because ssh uses the first value it gets for an option
    return ['-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', ...args]
}

export class ProxyCommand {
    /** Set once the command has ended by itself */
    exit: ProxyCommandExit|null = null
    address = ''

    private child: ChildProcess
    private server: Server
    private socket: Socket|null = null
    private onLine: ((line: string) => void)|null
    private lines = 0
    private partial = ''
    private needsUser = false
    private stopped = false
    private closed: Promise<void>

    private constructor (child: ChildProcess, onLine: (line: string) => void) {
        this.child = child
        this.onLine = onLine
        this.server = createServer({ allowHalfOpen: true }, socket => this.accept(socket))
        this.server.maxConnections = 1
        this.closed = new Promise(resolve => {
            child.once('close', (code, signal) => {
                this.flushLine()
                this.exit = { code, signal, needsUser: this.needsUser }
                resolve()
            })
        })
        child.stderr!.setEncoding('utf8')
        child.stderr!.on('data', (data: string) => this.readErrorOutput(data))
        // Writing to a command that has ended; its exit is what gets reported
        child.stdin!.on('error', () => null)
        child.stdout!.on('error', () => null)
    }

    /** Rejects when the program cannot be started. `onLine` gets its error output until `mute()`. */
    static async start (program: string, args: string[], onLine: (line: string) => void): Promise<ProxyCommand> {
        const child = spawn(program, withoutEmptyPasswords(program, args, process.env), {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            // Its own session: it cannot ask for a password in the terminal the application was
            // started from, and it can be stopped together with the processes it starts.
            detached: process.platform !== 'win32',
        })
        await new Promise<void>((resolve, reject) => {
            child.once('spawn', resolve)
            child.once('error', reject)
        })
        child.on('error', () => null)
        const proxy = new ProxyCommand(child, onLine)
        try {
            await new Promise<void>((resolve, reject) => {
                proxy.server.once('error', reject)
                proxy.server.listen(0, '127.0.0.1', resolve)
            })
        } catch (error) {
            proxy.stop()
            throw error
        }
        proxy.address = `127.0.0.1:${(proxy.server.address() as AddressInfo).port}`
        return proxy
    }

    /** How the command ended, waiting a moment for an end that is already under way */
    async whenExited (timeoutMs: number): Promise<ProxyCommandExit|null> {
        let timer: ReturnType<typeof setTimeout>|undefined = undefined
        await Promise.race([this.closed, new Promise(resolve => { timer = setTimeout(resolve, timeoutMs) })])
        clearTimeout(timer)
        return this.exit
    }

    /** Stop passing on error output: a session is using the terminal now */
    mute (): void {
        this.onLine = null
    }

    stop (): void {
        if (this.stopped) {
            return
        }
        this.stopped = true
        this.mute()
        this.server.close()
        this.socket?.destroy()
        if (this.exit) {
            return
        }
        this.kill('SIGTERM')
        const timer = setTimeout(() => {
            if (!this.exit) {
                this.kill('SIGKILL')
            }
        }, KILL_DELAY_MS)
        this.closed.then(() => clearTimeout(timer))
    }

    private accept (socket: Socket): void {
        this.socket = socket
        this.server.close()
        socket.setNoDelay(true)
        socket.on('error', () => null)
        socket.once('close', () => {
            // Usually it is ending already: let it, so that its exit code is known
            this.child.stdin!.destroy()
            setTimeout(() => this.stop(), EXIT_GRACE_MS)
        })
        socket.pipe(this.child.stdin!)
        const stdout = this.child.stdout!
        if (stdout.readableEnded || stdout.destroyed) {
            socket.destroySoon()
            return
        }
        // The end of the command's output ends the connection, once all of it is written
        stdout.once('end', () => socket.destroySoon())
        stdout.pipe(socket, { end: false })
    }

    private kill (signal: 'SIGTERM'|'SIGKILL'): void {
        try {
            if (process.platform !== 'win32' && this.child.pid) {
                process.kill(-this.child.pid, signal)
            } else {
                this.child.kill(signal)
            }
        } catch {
            // Already gone
        }
    }

    private readErrorOutput (data: string): void {
        const parts = (this.partial + data).split(/\r?\n|\r/)
        this.partial = parts.pop()!.slice(0, MAX_LINE_LENGTH)
        for (const line of parts) {
            this.reportLine(line)
        }
    }

    private flushLine (): void {
        this.reportLine(this.partial)
        this.partial = ''
    }

    private reportLine (raw: string): void {
        const line = cleanProxyOutput(raw)
        if (!line.trim()) {
            return
        }
        this.needsUser ||= isLoginProblem(line)
        if (this.lines < MAX_LINES) {
            this.lines++
            this.onLine?.(line)
        }
    }
}
