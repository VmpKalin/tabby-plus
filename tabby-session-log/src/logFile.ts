import * as fs from 'fs'
import * as path from 'path'

import { buildFileName, isDirectChild } from './model/fileName'
import { LogFileInfo, OWN_HEAD_BYTES, WriteBudget, isLogFileName, isOwnLogHead, planRetention } from './model/limits'

export interface LogFileOptions {
    directory: string
    /** Sanitised name without extension, see renderFileName() */
    baseName: string
    extension: string
    maxPendingBytes: number
    /** Written at the top of the first file */
    header: string
    /** The line that stands in for output that was dropped */
    dropMarker: (bytes: number) => string
    /** Called once, when writing failed and the recording is over */
    onError: (error: Error) => void
    flushInterval?: number
}

const MAX_NAME_ATTEMPTS = 50
const DEFAULT_FLUSH_INTERVAL = 250
/** Queued output above this is written without waiting for the timer */
const EAGER_FLUSH_BYTES = 256 * 1024
/** How long closeSync() waits for a write that is under way */
const SYNC_WAIT = 300
/** Append, create, fail if the name exists */
const OPEN_FLAGS = 'ax'

/** Output, or the point where a new file starts */
type Item = Buffer|{ header: string }

/** Creates the log folder (owner-only where the system has such a thing) and returns its real path */
export async function prepareDirectory (directory: string): Promise<string> {
    if (!path.isAbsolute(directory)) {
        throw new Error('The log folder must be an absolute path')
    }
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })
    const stat = await fs.promises.stat(directory)
    if (!stat.isDirectory()) {
        throw new Error('The log folder is not a folder')
    }
    return fs.promises.realpath(directory)
}

/**
 * Appends to the files of one recording.
 *
 * - A file is always new: created exclusively (an existing name or a symlink is never
 *   written to) and readable by the owner only.
 * - write() never waits and never throws. What cannot be written fast enough is dropped
 *   and noted in the file; the queue has a fixed size.
 */
export class LogFile {
    /** Every file this recording has created, oldest first */
    readonly paths: string[] = []

    private handle: fs.promises.FileHandle|null = null
    /** Not yet handed to the disk */
    private queue: Item[] = []
    private queuedBytes = 0
    /** Being written; the first item is the one in progress */
    private inFlight: Item[] = []
    /** How much of the first in-flight item is in the file */
    private headOffset = 0
    /** Where headOffset will be once the write call that is under way has finished; -1: none under way */
    private callEnd = -1
    /** Size of the current file as far as finished writes go, and what it will be after the call under way */
    private size = 0
    private expectedSize = 0
    private part = 1
    private attempt = 1
    private writing: Promise<void>|null = null
    private timer: ReturnType<typeof setTimeout>|null = null
    private failed = false
    private closed = false
    private budget: WriteBudget

    private constructor (private options: LogFileOptions, private directory: string) {
        this.budget = new WriteBudget(options.maxPendingBytes)
    }

    static async open (options: LogFileOptions): Promise<LogFile> {
        const file = new LogFile(options, await prepareDirectory(options.directory))
        await file.openPart(options.header)
        return file
    }

    get path (): string { return this.paths[this.paths.length - 1] }
    get active (): boolean { return !this.failed && !this.closed }

    /** False while output is being dropped because the disk cannot keep up */
    accepts (): boolean {
        return this.active && this.budget.accepts()
    }

    /** Counts output that was skipped, see accepts() */
    drop (bytes: number): void {
        this.budget.drop(bytes)
    }

    write (data: Buffer): void {
        if (!this.active || !data.length) {
            return
        }
        const dropped = this.budget.takeDropped()
        if (dropped) {
            this.enqueue(Buffer.from(this.options.dropMarker(dropped), 'utf8'))
        }
        this.enqueue(data)
        if (this.queuedBytes >= EAGER_FLUSH_BYTES) {
            this.pump()
        } else if (!this.timer) {
            this.timer = setTimeout(() => {
                this.timer = null
                this.pump()
            }, this.options.flushInterval ?? DEFAULT_FLUSH_INTERVAL)
        }
    }

    /** What is written from here on goes to a new file that starts with `header` */
    rotate (header: string): void {
        if (this.active) {
            this.queue.push({ header })
        }
    }

    /** Writes what is queued; resolves when it is on its way to the disk */
    async flush (): Promise<void> {
        while (this.active && (this.writing ?? this.queue.length)) {
            this.pump()
            await this.writing
        }
    }

    async close (): Promise<void> {
        if (this.closed) {
            return
        }
        this.noteDropped()
        await this.flush()
        if (this.isClosed()) {
            // closeSync() took over in the meantime
            return
        }
        this.closed = true
        this.clearTimer()
        await this.closeHandle()
    }

    /**
     * For when the window is going away and nothing asynchronous will finish; also safe in
     * the middle of close(). Everything still in memory is written in order: a write call
     * that is under way is waited for (briefly, by watching the file grow), then the rest
     * follows synchronously, new files after a rotation included. If that call does not land
     * in time the disk is stuck, and the tail is given up rather than written out of order
     * or allowed to hold up the exit.
     */
    closeSync (): void {
        if (this.closed) {
            return
        }
        this.noteDropped()
        this.closed = true
        this.clearTimer()
        const handle = this.handle
        this.handle = null
        const rest = [...this.inFlight, ...this.queue]
        this.inFlight = []
        this.queue = []
        this.queuedBytes = 0
        // No handle: failed, or a rotation is half-way and its file is not ours to finish from here
        if (handle && !this.failed) {
            try {
                let ready = true
                if (this.callEnd >= 0) {
                    ready = this.waitForSize(handle.fd, this.expectedSize)
                    const head = rest.shift() as Buffer
                    rest.unshift(head.subarray(this.callEnd))
                }
                if (ready) {
                    this.writeSync(handle.fd, rest)
                }
            } catch {
                // Nothing left to tell: the app is closing
            }
        }
        handle?.close().catch(() => null)
    }

    private enqueue (data: Buffer): void {
        this.queue.push(data)
        this.queuedBytes += data.length
        this.budget.add(data.length)
    }

    private noteDropped (): void {
        const dropped = this.budget.takeDropped(true)
        if (dropped && this.active) {
            this.enqueue(Buffer.from(this.options.dropMarker(dropped), 'utf8'))
        }
    }

    private clearTimer (): void {
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
    }

    private pump (): void {
        if (this.writing !== null || !this.active || !this.queue.length) {
            return
        }
        this.inFlight = this.queue
        const bytes = this.queuedBytes
        this.queue = []
        this.queuedBytes = 0
        this.writing = this.drain()
            .catch(error => this.fail(error))
            .then(() => {
                this.budget.done(bytes)
                this.writing = null
                if (this.queue.length && this.active) {
                    this.pump()
                }
            })
    }

    /** Writes the in-flight items one after another. Stops quietly once closeSync() has taken over. */
    private async drain (): Promise<void> {
        while (this.inFlight.length && !this.closed) {
            const item = this.inFlight[0]
            if (Buffer.isBuffer(item)) {
                let count = 1
                while (count < this.inFlight.length && Buffer.isBuffer(this.inFlight[count])) {
                    count++
                }
                if (count > 1) {
                    this.inFlight.splice(0, count, Buffer.concat(this.inFlight.slice(0, count) as Buffer[]))
                }
                await this.writeHead()
            } else {
                await this.closeHandle()
                this.part++
                await this.openPart(item.header)
            }
            if (this.isClosed()) {
                // The window went away during a rotation: let go of the file that was just opened
                await this.closeHandle()
                return
            }
            this.inFlight.shift()
            this.headOffset = 0
        }
    }

    private async writeHead (): Promise<void> {
        const data = this.inFlight[0] as Buffer
        while (this.headOffset < data.length) {
            const handle = this.handle
            if (!handle) {
                throw new Error('The log file is closed')
            }
            const length = data.length - this.headOffset
            this.callEnd = this.headOffset + length
            this.expectedSize = this.size + length
            let bytesWritten = 0
            try {
                bytesWritten = (await handle.write(data, this.headOffset, length, null)).bytesWritten
            } finally {
                this.callEnd = -1
            }
            if (this.closed) {
                return
            }
            if (bytesWritten <= 0) {
                throw new Error('Nothing could be written to the log file')
            }
            this.size += bytesWritten
            this.headOffset += bytesWritten
        }
    }

    private nextPath (): string {
        const name = buildFileName(this.options.baseName, this.options.extension, this.attempt, this.part)
        const filePath = path.join(this.directory, name)
        if (!isDirectChild(this.directory, filePath, path)) {
            throw new Error('The log file name leads outside the log folder')
        }
        return filePath
    }

    private async openPart (header: string): Promise<void> {
        for (; this.attempt <= MAX_NAME_ATTEMPTS; this.attempt++) {
            const filePath = this.nextPath()
            // O_CREAT | O_EXCL: fails for an existing file and for a symlink, even a dangling one
            const handle = await fs.promises.open(filePath, OPEN_FLAGS, 0o600).catch(error => {
                if (error.code === 'EEXIST') {
                    return null
                }
                throw error
            })
            if (!handle) {
                continue
            }
            const data = Buffer.from(header, 'utf8')
            try {
                let offset = 0
                while (offset < data.length) {
                    const { bytesWritten } = await handle.write(data, offset, data.length - offset, null)
                    if (bytesWritten <= 0) {
                        throw new Error('Nothing could be written to the log file')
                    }
                    offset += bytesWritten
                }
            } catch (error) {
                // Do not leave an empty file behind. It was created by this call, so it is ours to remove.
                await handle.close().catch(() => null)
                await fs.promises.unlink(filePath).catch(() => null)
                throw error
            }
            this.handle = handle
            this.size = data.length
            this.paths.push(filePath)
            return
        }
        throw new Error('No free file name in the log folder')
    }

    /** closeSync() only. `fd` belongs to a FileHandle and is closed by it; files opened here are closed here. */
    private writeSync (fd: number, items: Item[]): void {
        let current = fd
        try {
            for (const item of items) {
                if (Buffer.isBuffer(item)) {
                    if (item.length) {
                        fs.writeSync(current, item)
                    }
                    continue
                }
                this.part++
                const next = this.openPartSync(item.header)
                if (current !== fd) {
                    fs.closeSync(current)
                }
                current = next
            }
        } finally {
            if (current !== fd) {
                fs.closeSync(current)
            }
        }
    }

    private openPartSync (header: string): number {
        for (; this.attempt <= MAX_NAME_ATTEMPTS; this.attempt++) {
            const filePath = this.nextPath()
            let fd = -1
            try {
                fd = fs.openSync(filePath, OPEN_FLAGS, 0o600)
            } catch (error) {
                if (error.code === 'EEXIST') {
                    continue
                }
                throw error
            }
            this.paths.push(filePath)
            fs.writeSync(fd, header)
            return fd
        }
        throw new Error('No free file name in the log folder')
    }

    /** Whether the file reached `size` within the time allowed. Spins: this runs once, while the window closes. */
    private waitForSize (fd: number, size: number): boolean {
        const deadline = Date.now() + SYNC_WAIT
        for (;;) {
            if (fs.fstatSync(fd).size >= size) {
                return true
            }
            if (Date.now() > deadline) {
                return false
            }
        }
    }

    /** `closed` as a call: closeSync() can set it while an await is pending, which the compiler cannot see */
    private isClosed (): boolean {
        return this.closed
    }

    private async closeHandle (): Promise<void> {
        const handle = this.handle
        this.handle = null
        await handle?.close().catch(() => null)
    }

    private fail (error: Error): void {
        if (this.failed) {
            return
        }
        this.failed = true
        this.queue = []
        this.inFlight = []
        this.queuedBytes = 0
        this.clearTimer()
        void this.closeHandle()
        if (!this.closed) {
            this.options.onError(error)
        }
    }
}

/** The first bytes of a file, without following a link; '' if it cannot be read */
async function readHead (filePath: string): Promise<string> {
    let handle: fs.promises.FileHandle|null = null
    try {
        // eslint-disable-next-line no-bitwise
        handle = await fs.promises.open(filePath, fs.constants.O_RDONLY | ((fs.constants.O_NOFOLLOW as number|undefined) ?? 0))
        const buffer = Buffer.alloc(OWN_HEAD_BYTES)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        return buffer.subarray(0, bytesRead).toString('utf8')
    } catch {
        return ''
    } finally {
        await handle?.close().catch(() => null)
    }
}

/**
 * Deletes old logs, and only if the user asked for it (see planRetention). The folder is the
 * user's choice and may hold other things, so a file is only ever a candidate if it is a
 * regular `.log` or `.cast` file directly in the folder (no links) that starts with the
 * header this plugin writes. Everything else is neither counted nor touched.
 */
export async function applyRetention (directory: string, options: { retentionDays: number, maxTotalBytes: number, inUse: string[] }): Promise<string[]> {
    if (!(options.retentionDays > 0) && !(options.maxTotalBytes > 0)) {
        return []
    }
    const files: LogFileInfo[] = []
    for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
        if (!entry.isFile() || !isLogFileName(entry.name)) {
            continue
        }
        const filePath = path.join(directory, entry.name)
        if (!isDirectChild(directory, filePath, path)) {
            continue
        }
        try {
            const stat = await fs.promises.lstat(filePath)
            if (stat.isFile() && isOwnLogHead(entry.name, await readHead(filePath))) {
                files.push({ name: entry.name, size: stat.size, modifiedAt: stat.mtimeMs })
            }
        } catch {
            // Gone in the meantime
        }
    }
    const removed: string[] = []
    const inUse = new Set(options.inUse.map(x => path.basename(x)))
    for (const name of planRetention(files, { now: Date.now(), retentionDays: options.retentionDays, maxTotalBytes: options.maxTotalBytes, inUse })) {
        try {
            await fs.promises.unlink(path.join(directory, name))
            removed.push(name)
        } catch {
            // Read-only or open elsewhere: try again next time
        }
    }
    return removed
}
