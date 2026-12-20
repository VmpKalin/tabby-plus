import { promises as fs, constants as fsConstants, createReadStream } from 'fs'
import * as nodePath from 'path'
import * as crypto from 'crypto'
import { describeError } from '../errors'
import { formatSize } from '../listing'
import { ConflictAction, ConflictInfo, ConflictPolicy, availableActions, findFreeName } from '../queue/conflict'
import { CancelSignal, RunContext, TransferCancelled, TransferJob, TransferSkipped } from '../queue/transferQueue'
import { RemoteCapabilities, offsetReadCommand, parseSha256, sha256Command } from './commands'
import { replaceFile } from './publish'

// SSH_FXF_* open flags of SFTP v3 (the values russh exports as OPEN_*)
export const SFTP_READ = 0x01
export const SFTP_WRITE = 0x02
export const SFTP_APPEND = 0x04
export const SFTP_CREATE = 0x08
export const SFTP_TRUNCATE = 0x10
/** SSH_FXF_EXCL: fail when the name exists, a symlink included. russh accepts it but does not export it */
export const SFTP_EXCL = 0x20

/** Unfinished transfers are written under this name and renamed when complete */
export const PART_SUFFIX = '.part'

const UPLOAD_CHUNK = 256 * 1024
/**
 * Offset downloads arrive as channel data with no way to slow the sender down, so they are
 * requested in pieces: at most this much can pile up in memory if the disk is slower than the network.
 */
export const EXEC_SEGMENT = 32 * 1024 * 1024
/** `sha256sum` prints one short line; a server that keeps talking is cut off here */
const CHECKSUM_OUTPUT_LIMIT = 4096
/** A new local file whose remote permissions are unknown gets what the system would give it */
const DEFAULT_FILE_MODE = 0o666

export interface RemoteHandle {
    /** An empty array means end of file */
    read: () => Promise<Uint8Array>
    write: (chunk: Uint8Array) => Promise<void>
    close: () => Promise<void>
}

export interface RemoteStat {
    size: number
    mode: number
    isDirectory: boolean
    modified: number
}

/** The remote operations transfers need; implemented over tabby-ssh's SFTPSession and exec channels */
export interface RemoteApi {
    open: (path: string, flags: number) => Promise<RemoteHandle>
    /** Follows symlinks; rejects when the path does not exist */
    stat: (path: string) => Promise<RemoteStat>
    /** Whether the name itself is a symbolic link, wherever it leads (also nowhere) */
    isSymlink: (path: string) => Promise<boolean>
    rename: (from: string, to: string) => Promise<void>
    unlink: (path: string) => Promise<void>
    chmod: (path: string, mode: number) => Promise<void>
    /** Runs a command in the remote shell and streams its stdout; resolves when it has ended */
    exec: (command: string, onData: (chunk: Uint8Array) => void, signal?: CancelSignal) => Promise<void>
    capabilities: () => Promise<RemoteCapabilities>
}

export type ChecksumMode = 'never'|'resumed'|'always'

export interface FileJob {
    direction: 'upload'|'download'
    /** Download: remote path. Upload: local path */
    source: string
    /** Download: local path. Upload: remote path */
    target: string
    /** Answer to a conflict decided up front; the user is not asked */
    presetAction?: ConflictAction
    /** Upload: permission bits to set on the remote file afterwards, whatever it had before */
    restoreMode?: number
    /**
     * Download: a private working copy ("Edit locally"). It is readable by the current user
     * only and never takes the remote permissions, execute bits least of all.
     */
    privateCopy?: boolean
    /** Called after the job has finished successfully, with the path it ended up at */
    onDone?: (target: string) => void
}

export interface EngineOptions {
    /** The current connection; throws when there is none */
    remote: () => RemoteApi
    conflicts: ConflictPolicy
    checksum: () => ChecksumMode
    /** Whether local files have meaningful POSIX modes */
    localHasModes: boolean
    /** Whether downloads keep the server's execute bits; off unless the user asked for it */
    keepExecute?: () => boolean
    /** The local disk does not tell "File" from "file"; defaults to what the platform usually does */
    localFoldsCase?: boolean
}

interface LocalStat {
    size: number
    isDirectory: boolean
    isSymlink: boolean
    modified: number
}

/** `follow: false` describes a link itself instead of what it points at */
async function localStat (path: string, follow = true): Promise<LocalStat|null> {
    try {
        const stat = await (follow ? fs.stat(path) : fs.lstat(path))
        return { size: stat.size, isDirectory: stat.isDirectory(), isSymlink: stat.isSymbolicLink(), modified: stat.mtimeMs }
    } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') {
            return null
        }
        throw error
    }
}

/** Permission bits for a downloaded file */
export function downloadMode (remoteMode: number, options: { privateCopy?: boolean, keepExecute?: boolean, umask: number }): number {
    if (options.privateCopy) {
        return 0o600
    }
    if (!(remoteMode & 0o777)) {
        return DEFAULT_FILE_MODE & ~options.umask
    }
    return remoteMode & (options.keepExecute ? 0o777 : 0o666)
}

const LINK_REFUSED = 'The partial file (.part) is a link: nothing is written through it. Remove it and try again'

async function remoteStat (remote: RemoteApi, path: string): Promise<RemoteStat|null> {
    try {
        return await remote.stat(path)
    } catch (error) {
        if (describeError(error).kind === 'not-found') {
            return null
        }
        throw error
    }
}

function percent (part: number, whole: number): string {
    return whole > 0 ? `${Math.floor(part * 100 / whole)}%` : '0%'
}

export async function sha256OfLocalFile (path: string, signal?: CancelSignal): Promise<string> {
    const hash = crypto.createHash('sha256')
    const stream = createReadStream(path)
    const unregister = signal?.onCancel(() => stream.destroy(new TransferCancelled()))
    try {
        for await (const chunk of stream) {
            hash.update(chunk as Buffer)
        }
    } finally {
        unregister?.()
    }
    return hash.digest('hex')
}

export async function sha256OfRemoteFile (remote: RemoteApi, path: string, signal?: CancelSignal): Promise<string> {
    const chunks: Buffer[] = []
    let received = 0
    // Its own signal, so that a server that floods the channel can be cut off
    const stop = new CancelSignal()
    const unregister = signal?.onCancel(() => stop.cancel())
    try {
        await remote.exec(sha256Command(path), chunk => {
            if (received > CHECKSUM_OUTPUT_LIMIT) {
                return
            }
            received += chunk.length
            if (received > CHECKSUM_OUTPUT_LIMIT) {
                stop.cancel()
                return
            }
            chunks.push(Buffer.from(chunk))
        }, stop)
    } catch (error) {
        if (received <= CHECKSUM_OUTPUT_LIMIT) {
            throw error
        }
    } finally {
        unregister?.()
    }
    if (received > CHECKSUM_OUTPUT_LIMIT) {
        throw new Error('The server sent too much output instead of a checksum')
    }
    const digest = parseSha256(Buffer.concat(chunks).toString('utf8'))
    if (!digest) {
        throw new Error('The server did not return a checksum')
    }
    return digest
}

/**
 * Copies one file between the local disk and the server. Used as the transfer queue's runner.
 *
 * Both directions write to `<name>.part` and rename when complete, verify the size, and can
 * continue a `.part` left by an earlier attempt:
 * - uploads reopen it with SSH_FXF_APPEND (and check that the server really appended);
 * - downloads need to read from an offset, which russh's SFTP file cannot do, so the rest is
 *   fetched with `tail | head` over an exec channel when the server has a POSIX shell.
 * Otherwise the transfer starts over.
 */
export class TransferEngine {
    /** `.part` files this engine has written to: a leftover among them is its own to replace */
    private ownParts = new Set<string>()
    /** `.part` files being written right now */
    private activeParts = new Set<string>()
    private localFoldsCase: boolean

    constructor (private options: EngineOptions) {
        this.localFoldsCase = options.localFoldsCase ?? (process.platform === 'win32' || process.platform === 'darwin')
    }

    run = async (job: TransferJob<FileJob>, context: RunContext): Promise<void> => {
        if (job.payload.direction === 'upload') {
            await this.upload(job, context)
        } else {
            await this.download(job, context)
        }
    }

    private async decide (job: TransferJob<FileJob>, info: ConflictInfo, context: RunContext): Promise<ConflictAction> {
        const actions = availableActions(info)
        if (!actions.length) {
            return 'overwrite'
        }
        const preset = job.payload.presetAction
        // A preset answers for the destination file. A `.part` of unknown origin is not covered by it
        const foreignPart = info.partSize !== null && !info.partIsOwn
        const action = preset && actions.includes(preset) && !foreignPart ? preset : await this.options.conflicts.resolve(info)
        context.signal.throwIfCancelled()
        if (!action) {
            // The dialog was dismissed: nothing was decided, so nothing is touched
            throw new TransferCancelled()
        }
        if (action === 'skip') {
            throw new TransferSkipped()
        }
        return action
    }

    private partKey (direction: FileJob['direction'], part: string): string {
        // Two names that are one file on this disk must not be written as two
        return `${direction}:${direction === 'download' && this.localFoldsCase ? part.normalize('NFC').toLowerCase() : part}`
    }

    /**
     * Marks `part` as being written until `work` has ended. With several transfers running,
     * two that end up at one destination would otherwise interleave their data in one file.
     */
    private async claim<T> (direction: FileJob['direction'], part: string, work: () => Promise<T>): Promise<T> {
        const key = this.partKey(direction, part)
        if (this.activeParts.has(key)) {
            throw new Error('Another transfer is writing to this file right now. Retry when it has finished')
        }
        this.activeParts.add(key)
        try {
            return await work()
        } finally {
            this.activeParts.delete(key)
        }
    }

    private wantChecksum (resumed: boolean): boolean {
        const mode = this.options.checksum()
        return mode === 'always' || mode === 'resumed' && resumed
    }

    private async download (job: TransferJob<FileJob>, context: RunContext): Promise<void> {
        const remote = this.options.remote()
        const source = job.payload.source
        const sourceStat = await remote.stat(source)
        if (sourceStat.isDirectory) {
            throw new Error('This is a folder')
        }
        const size = sourceStat.size
        context.setSize(size)

        let target = job.payload.target
        let part = target + PART_SUFFIX
        // lstat: a link planted under the .part name must be seen as a link, also when it leads nowhere
        const [targetStat, partStat] = await Promise.all([localStat(target), localStat(part, false)])
        if (targetStat?.isDirectory) {
            throw new Error('A folder with this name is in the way')
        }
        if (partStat?.isSymlink) {
            throw new Error(LINK_REFUSED)
        }
        const action = await this.decide(job, {
            name: job.name,
            direction: 'download',
            sourceSize: size,
            sourceModified: sourceStat.modified,
            targetSize: targetStat ? targetStat.size : null,
            targetModified: targetStat?.modified,
            partSize: partStat && !partStat.isDirectory ? partStat.size : null,
            partIsOwn: this.ownParts.has(this.partKey('download', part)),
        }, context)

        let offset = 0
        let restartReason = ''
        if (action === 'rename') {
            const directory = nodePath.dirname(target)
            const name = await findFreeName(nodePath.basename(target), async candidate =>
                await localStat(nodePath.join(directory, candidate), false) !== null ||
                await localStat(nodePath.join(directory, candidate + PART_SUFFIX), false) !== null)
            target = nodePath.join(directory, name)
            part = target + PART_SUFFIX
        } else if (action === 'resume' && partStat) {
            if ((await remote.capabilities()).offsetRead) {
                offset = partStat.size
            } else {
                restartReason = 'This server cannot resume downloads: started over'
                context.setNote(restartReason)
            }
        }
        const finalTarget = target
        const finalPart = part
        await this.claim('download', part, () => this.downloadInto(job, context, remote, sourceStat, finalTarget, finalPart, offset, restartReason))
    }

    private async downloadInto (
        job: TransferJob<FileJob>,
        context: RunContext,
        remote: RemoteApi,
        sourceStat: RemoteStat,
        target: string,
        part: string,
        offset: number,
        restartReason: string,
    ): Promise<void> {
        const source = job.payload.source
        const size = sourceStat.size
        const partKey = this.partKey('download', part)

        await fs.mkdir(nodePath.dirname(part), { recursive: true })
        // Never through a link (O_NOFOLLOW does not exist on Windows; the lstat above stands there)
        const noFollow = fsConstants.O_NOFOLLOW ?? 0 // eslint-disable-line @typescript-eslint/no-unnecessary-condition
        if (offset === 0) {
            // A fresh file of our own, private until it is complete: whatever has the name goes
            // (unlink removes a link, not its target) and the name must be free when we create it
            await fs.unlink(part).catch(error => {
                if ((error as { code?: string }).code !== 'ENOENT') {
                    throw error
                }
            })
        }
        const file = offset > 0
            ? await fs.open(part, fsConstants.O_RDWR | noFollow)
            : await fs.open(part, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow, 0o600)
        this.ownParts.add(partKey)
        try {
            if (offset > 0) {
                await file.truncate(offset)
                context.resumedFrom(offset)
                context.setNote(`Resumed at ${percent(offset, size)}`)
                await this.readFromOffset(remote, source, file, offset, size, context)
            } else {
                await this.readWhole(remote, source, file, size, context)
            }
        } finally {
            await file.close()
        }

        const written = (await fs.lstat(part)).size
        if (written !== size) {
            throw new Error(`Size mismatch: the server has ${size} bytes, ${written} were written. The partial file was kept`)
        }
        let verified = false
        if (this.wantChecksum(offset > 0) && (await remote.capabilities()).sha256) {
            const [local, remoteDigest] = await Promise.all([
                sha256OfLocalFile(part, context.signal),
                sha256OfRemoteFile(remote, source, context.signal),
            ])
            context.signal.throwIfCancelled()
            if (local !== remoteDigest) {
                // A partial file that does not match the source can never be resumed into a good one
                await fs.unlink(part).catch(() => null)
                this.ownParts.delete(partKey)
                throw new Error('Checksum mismatch: the remote file differs from what was downloaded (it may have changed since the transfer was interrupted). The partial file was removed')
            }
            verified = true
        }

        context.signal.throwIfCancelled()
        let modeFailed = false
        if (this.options.localHasModes) {
            // Before the rename: the file never shows up under its real name with other permissions
            const mode = downloadMode(sourceStat.mode, {
                privateCopy: job.payload.privateCopy,
                keepExecute: this.options.keepExecute?.(),
                umask: process.umask(),
            })
            await fs.chmod(part, mode).catch(() => {
                modeFailed = true
            })
        }
        await fs.rename(part, target)
        this.ownParts.delete(partKey)
        if (sourceStat.modified) {
            const time = new Date(sourceStat.modified)
            await fs.utimes(target, time, time).catch(() => null)
        }
        this.finishNote(context, offset, size, verified, restartReason, modeFailed)
        job.payload.onDone?.(target)
    }

    private finishNote (context: RunContext, offset: number, size: number, verified: boolean, restartReason: string, modeFailed = false): void {
        const parts: string[] = restartReason ? [restartReason] : []
        if (offset > 0) {
            parts.push(`Resumed at ${percent(offset, size)} (${formatSize(offset)})`)
        }
        parts.push(verified ? 'SHA-256 verified' : 'Size verified')
        if (modeFailed) {
            parts.push('Could not set the permissions')
        }
        context.setNote(parts.join(', '))
    }

    private async readWhole (remote: RemoteApi, source: string, file: fs.FileHandle, size: number, context: RunContext): Promise<void> {
        const handle = await remote.open(source, SFTP_READ)
        let position = 0
        try {
            while (true) {
                context.signal.throwIfCancelled()
                const chunk = await handle.read()
                if (!chunk.length) {
                    break
                }
                if (position + chunk.length > size) {
                    // Without this a server could fill the disk by never ending the file
                    throw new Error(`The server sent more than the ${size} bytes it announced. The file may be growing; stopped`)
                }
                await file.write(chunk, 0, chunk.length, position)
                position += chunk.length
                context.progress(position)
            }
        } finally {
            await handle.close().catch(() => null)
        }
    }

    private async readFromOffset (remote: RemoteApi, source: string, file: fs.FileHandle, offset: number, size: number, context: RunContext): Promise<void> {
        let position = offset
        while (position < size) {
            context.signal.throwIfCancelled()
            const length = Math.min(EXEC_SEGMENT, size - position)
            const start = position
            let received = 0
            let writes: Promise<unknown> = Promise.resolve()
            await remote.exec(offsetReadCommand(source, start, length), chunk => {
                const at = start + received
                received += chunk.length
                if (received > length) {
                    return
                }
                writes = writes.then(async () => {
                    await file.write(chunk, 0, chunk.length, at)
                    context.progress(at + chunk.length)
                })
            }, context.signal)
            await writes
            context.signal.throwIfCancelled()
            if (received !== length) {
                throw new Error(`The server sent ${received} of ${length} bytes. The connection may have dropped or the file changed`)
            }
            position += length
        }
    }

    private async upload (job: TransferJob<FileJob>, context: RunContext): Promise<void> {
        const remote = this.options.remote()
        const source = job.payload.source
        const sourceStat = await fs.stat(source)
        if (sourceStat.isDirectory()) {
            throw new Error('This is a folder')
        }
        const size = sourceStat.size
        context.setSize(size)

        let target = job.payload.target
        let part = target + PART_SUFFIX
        const [targetStat, partStat] = await Promise.all([remoteStat(remote, target), remoteStat(remote, part)])
        if (targetStat?.isDirectory) {
            throw new Error('A folder with this name is in the way')
        }
        // stat follows links, so a link that leads nowhere looks absent here: the exclusive
        // create below is what refuses that one
        if (partStat && await remote.isSymlink(part)) {
            throw new Error(LINK_REFUSED)
        }
        const action = await this.decide(job, {
            name: job.name,
            direction: 'upload',
            sourceSize: size,
            sourceModified: sourceStat.mtimeMs,
            targetSize: targetStat ? targetStat.size : null,
            targetModified: targetStat?.modified,
            partSize: partStat && !partStat.isDirectory ? partStat.size : null,
            partIsOwn: this.ownParts.has(this.partKey('upload', part)),
        }, context)

        let offset = 0
        let replaces = targetStat
        let partExists = partStat !== null
        if (action === 'rename') {
            const directory = nodePath.posix.dirname(target)
            const name = await findFreeName(nodePath.posix.basename(target), async candidate =>
                await remoteStat(remote, nodePath.posix.join(directory, candidate)) !== null ||
                await remoteStat(remote, nodePath.posix.join(directory, candidate + PART_SUFFIX)) !== null)
            target = nodePath.posix.join(directory, name)
            part = target + PART_SUFFIX
            replaces = null
            partExists = false
        } else if (action === 'resume' && partStat) {
            offset = partStat.size
        }
        const finalTarget = target
        const finalPart = part
        await this.claim('upload', part, () => this.uploadInto(job, context, remote, sourceStat, finalTarget, finalPart, offset, replaces, partExists))
    }

    private async uploadInto (
        job: TransferJob<FileJob>,
        context: RunContext,
        remote: RemoteApi,
        sourceStat: { size: number, mode: number },
        target: string,
        part: string,
        resumeAt: number,
        replaces: RemoteStat|null,
        partExists: boolean,
    ): Promise<void> {
        const source = job.payload.source
        const size = sourceStat.size
        let offset = resumeAt
        const partKey = this.partKey('upload', part)
        let restartReason = ''
        let modeFailed = false
        // A replaced file keeps its permissions; a new one gets the local ones where those mean something
        const mode = (job.payload.restoreMode ?? replaces?.mode ?? (this.options.localHasModes ? sourceStat.mode : 0)) & 0o7777

        const file = await fs.open(source, 'r')
        let position = 0
        try {
            const readChunk = async (): Promise<Buffer> => {
                const buffer = Buffer.allocUnsafe(UPLOAD_CHUNK)
                const { bytesRead } = await file.read(buffer, 0, UPLOAD_CHUNK, position)
                return buffer.subarray(0, bytesRead)
            }

            if (offset > 0) {
                // russh cannot seek, so resuming relies on the server appending. SFTP v3 leaves
                // SSH_FXF_APPEND loosely specified; a server that ignores it would write this
                // chunk at offset 0. Check before trusting it with the rest.
                position = offset
                const first = await readChunk()
                const probe = await remote.open(part, SFTP_WRITE | SFTP_APPEND)
                this.ownParts.add(partKey)
                try {
                    await probe.write(first)
                } finally {
                    await probe.close()
                }
                if ((await remote.stat(part)).size === offset + first.length) {
                    position = offset + first.length
                    context.resumedFrom(offset)
                    context.progress(position)
                    context.setNote(`Resumed at ${percent(offset, size)}`)
                } else {
                    offset = 0
                    position = 0
                    restartReason = 'This server does not append to files: started over'
                    context.setNote(restartReason)
                }
            }

            const handle = offset > 0
                ? await remote.open(part, SFTP_WRITE | SFTP_APPEND)
                : await this.createRemotePart(remote, part, partExists)
            if (offset === 0) {
                this.ownParts.add(partKey)
                if (mode) {
                    // The data is on the server under a temporary name for as long as the upload
                    // takes: nobody but the owner reads it there, whatever the server's umask
                    await remote.chmod(part, mode & 0o700 | 0o600).catch(() => {
                        modeFailed = true
                    })
                }
            }
            try {
                while (true) {
                    context.signal.throwIfCancelled()
                    const chunk = await readChunk()
                    if (!chunk.length) {
                        break
                    }
                    await handle.write(chunk)
                    position += chunk.length
                    context.progress(position)
                }
            } finally {
                await handle.close()
            }
        } finally {
            await file.close()
        }

        const written = (await remote.stat(part)).size
        if (written !== size) {
            throw new Error(`Size mismatch: the local file has ${size} bytes, the server has ${written}. The partial file was kept`)
        }
        let verified = false
        if (this.wantChecksum(offset > 0) && (await remote.capabilities()).sha256) {
            const [local, remoteDigest] = await Promise.all([
                sha256OfLocalFile(source, context.signal),
                sha256OfRemoteFile(remote, part, context.signal),
            ])
            context.signal.throwIfCancelled()
            if (local !== remoteDigest) {
                await remote.unlink(part).catch(() => null)
                this.ownParts.delete(partKey)
                throw new Error('Checksum mismatch: the uploaded file differs from the local one (it may have changed since the transfer was interrupted). The partial file was removed')
            }
            verified = true
        }

        context.signal.throwIfCancelled()
        const backup = `${target}.tabby-backup-${crypto.randomBytes(6).toString('hex')}`
        await replaceFile({
            rename: (from, to) => remote.rename(from, to),
            unlink: path => remote.unlink(path),
            exists: async path => await remoteStat(remote, path) !== null,
        }, part, target, backup)
        this.ownParts.delete(partKey)

        if (mode) {
            await remote.chmod(target, mode).catch(() => {
                modeFailed = true
            })
        }
        this.finishNote(context, offset, size, verified, restartReason, modeFailed)
        job.payload.onDone?.(target)
    }

    /**
     * Creates the remote `.part` anew. SSH_FXF_EXCL makes the server refuse a name that is
     * taken, a symlink someone put there included, so the upload cannot be steered into
     * another file; a leftover we were allowed to replace is removed first.
     */
    private async createRemotePart (remote: RemoteApi, part: string, exists: boolean): Promise<RemoteHandle> {
        if (exists) {
            await remote.unlink(part).catch(error => {
                if (describeError(error).kind !== 'not-found') {
                    throw error
                }
            })
        }
        try {
            return await remote.open(part, SFTP_WRITE | SFTP_CREATE | SFTP_EXCL)
        } catch (error) {
            if (await remote.isSymlink(part).catch(() => false)) {
                throw new Error(LINK_REFUSED)
            }
            throw error
        }
    }
}
