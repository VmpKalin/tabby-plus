import { Observable, Subject, merge, take } from 'rxjs'
import { SFTPSession, SSHSession } from 'tabby-ssh'
import { describeError } from '../errors'
import { FileEntry } from '../listing'
import { CancelSignal } from '../queue/transferQueue'
import { CAPABILITY_PROBE, RemoteCapabilities, parseCapabilities } from '../transfer/commands'
import { RemoteApi, RemoteHandle, RemoteStat } from '../transfer/engine'
import { drainExecChannel } from '../transfer/exec'
import { PaneFs, mapLimit } from './paneFs'

const SYMLINK_STAT_CONCURRENCY = 8
const SYMLINK_STAT_LIMIT = 500
const PROBE_TIMEOUT = 10000
/** The probes print a few lines; a login script may add a banner, a hostile server anything */
const PROBE_OUTPUT_LIMIT = 64 * 1024
// russh.SFTPFileType.Directory; a const enum, spelled out so that this file needs no russh import
const NATIVE_TYPE_DIRECTORY = 0

/**
 * The server side of a pane and of transfers, on top of the SSH tab's own connection:
 * SFTP through tabby-ssh's SFTPSession, plus exec channels for what SFTP v3 via russh cannot do.
 */
export class RemoteFs implements PaneFs, RemoteApi {
    readonly kind = 'remote'
    readonly flavor = 'posix'
    readonly hasModes = true
    /** Emits once when the connection or its SFTP channel goes away */
    readonly closed$: Observable<void>
    private capabilityProbe: Promise<RemoteCapabilities>|null = null
    private homePath: Promise<string>|null = null

    private constructor (private ssh: SSHSession, private sftp: SFTPSession) {
        const closed = new Subject<void>()
        merge(ssh.willDestroy$, sftp.closed$).pipe(take(1)).subscribe({
            next: () => closed.next(),
            complete: () => closed.complete(),
        })
        this.closed$ = closed
    }

    /** Opens SFTP on an already authenticated session: no second login. tabby-ssh reuses one SFTP channel per connection */
    static async open (ssh: SSHSession): Promise<RemoteFs> {
        return new RemoteFs(ssh, await ssh.openSFTP())
    }

    /**
     * The login directory. SFTP's realpath is not exposed by russh, so this asks the shell;
     * accounts without one start at "/".
     */
    home (): Promise<string> {
        this.homePath ??= this.execText('pwd').then(
            output => {
                const path = output.trim().split(/\r?\n/).pop() ?? ''
                return path.startsWith('/') ? path : '/'
            },
            () => '/',
        )
        return this.homePath
    }

    async list (directory: string): Promise<FileEntry[]> {
        const files = await this.sftp.readdir(directory)
        const entries: FileEntry[] = files.map(file => ({
            name: file.name,
            path: file.fullPath,
            isDirectory: file.isDirectory,
            isSymlink: file.isSymlink,
            size: file.size,
            modified: file.modified.getTime(),
            mode: file.mode,
        }))
        // Whether a link leads to a folder takes a round trip each: bounded, so that a
        // directory full of links still opens quickly
        const links = entries.filter(x => x.isSymlink).slice(0, SYMLINK_STAT_LIMIT)
        await mapLimit(links, SYMLINK_STAT_CONCURRENCY, async entry => {
            entry.linkTarget = await this.sftp.readlink(entry.path).catch(() => undefined)
            try {
                const target = await this.stat(entry.path)
                entry.isDirectory = target.isDirectory
                entry.size = target.size
            } catch (error) {
                entry.broken = describeError(error).kind === 'not-found'
            }
        })
        return entries
    }

    async exists (path: string): Promise<boolean> {
        try {
            await this.stat(path)
            return true
        } catch (error) {
            if (describeError(error).kind === 'not-found') {
                return false
            }
            throw error
        }
    }

    mkdir (path: string): Promise<void> {
        return this.sftp.mkdir(path)
    }

    rename (from: string, to: string): Promise<void> {
        return this.sftp.rename(from, to)
    }

    removeFile (path: string): Promise<void> {
        return this.sftp.unlink(path)
    }

    unlink (path: string): Promise<void> {
        return this.sftp.unlink(path)
    }

    removeDirectory (path: string): Promise<void> {
        return this.sftp.rmdir(path)
    }

    chmod (path: string, mode: number): Promise<void> {
        return this.sftp.chmod(path, mode & 0o7777)
    }

    async open (path: string, flags: number): Promise<RemoteHandle> {
        return this.sftp.open(path, flags)
    }

    async stat (path: string): Promise<RemoteStat> {
        // russh's SFTP.stat() copies its native result with Object.assign, which loses the
        // getter-backed permissions and mtime. Until that is fixed there, read the native
        // object when it can be reached and fall back to the lossy public call otherwise.
        const native = (this.sftp as any).sftp?.inner
        if (typeof native?.stat === 'function') {
            const metadata = await native.stat(path)
            return {
                size: parseInt(metadata.size),
                mode: metadata.permissions ?? 0,
                isDirectory: metadata.type() === NATIVE_TYPE_DIRECTORY,
                modified: (metadata.mtime ?? 0) * 1000,
            }
        }
        const file = await this.sftp.stat(path)
        return { size: file.size, mode: file.mode, isDirectory: file.isDirectory, modified: file.modified.getTime() }
    }

    async isSymlink (path: string): Promise<boolean> {
        // russh has no lstat. readlink answers only for a link, also for one that leads nowhere
        return this.sftp.readlink(path).then(() => true, () => false)
    }

    async exec (command: string, onData: (chunk: Uint8Array) => void, signal?: CancelSignal): Promise<void> {
        const channel = await this.ssh.openExecChannel(command)
        await drainExecChannel(channel, onData, signal)
    }

    capabilities (): Promise<RemoteCapabilities> {
        this.capabilityProbe ??= this.execText(CAPABILITY_PROBE).then(
            parseCapabilities,
            // No shell (SFTP-only account, Windows server...): nothing beyond plain SFTP
            () => ({ offsetRead: false, sha256: false }),
        )
        return this.capabilityProbe
    }

    private async execText (command: string): Promise<string> {
        const chunks: Buffer[] = []
        let received = 0
        const signal = new CancelSignal()
        // A forced command or a login banner script may never finish
        const timer = setTimeout(() => signal.cancel(), PROBE_TIMEOUT)
        try {
            await this.exec(command, chunk => {
                received += chunk.length
                if (received > PROBE_OUTPUT_LIMIT) {
                    // Rejects: the caller falls back to what it does without a shell
                    signal.cancel()
                    return
                }
                chunks.push(Buffer.from(chunk))
            }, signal)
        } finally {
            clearTimeout(timer)
        }
        return Buffer.concat(chunks).toString('utf8')
    }
}
