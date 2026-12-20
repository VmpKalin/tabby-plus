import { promises as fs, watch, FSWatcher } from 'fs'
import * as os from 'os'
import * as nodePath from 'path'
import { FileEntry } from './listing'
import { PathFlavor, isUnsafeName, sanitizeName } from './paths'
import { NewJob, TransferJob } from './queue/transferQueue'
import { FileJob } from './transfer/engine'

/** Editors write in bursts (truncate, write, rename): wait until the file has been quiet this long */
const SAVE_DEBOUNCE = 1000
/** Opening the file touches it; changes right after the download are not saves */
const WATCH_DELAY = 1000
/** Prefix of the temp folders; mkdtemp adds six characters */
const TEMP_PREFIX = 'tabby-sftp-plus-'
const TEMP_NAME = /^tabby-sftp-plus-[A-Za-z0-9]{6}$/
/** Holds the process id of the window that uses a temp folder */
const OWNER_FILE = '.tabby-sftp-plus-owner'
const STALE_AFTER = 24 * 60 * 60 * 1000

/**
 * Extensions the OS default handler runs (or installs, or imports) rather than shows:
 * Windows scripts and programs, macOS Terminal and Automator documents, Linux launchers.
 */
const RUNNABLE_EXTENSIONS = new Set([
    'bat', 'cmd', 'com', 'exe', 'js', 'jse', 'vbs', 'vbe', 'wsf', 'wsh', 'hta', 'lnk', 'scr', 'msi', 'ps1',
    'py', 'pyw', 'sh', 'command', 'terminal', 'tool', 'app', 'desktop', 'scpt', 'workflow', 'action', 'jar', 'reg',
])

/**
 * Whether opening a file of this name with the OS default application may run it instead of
 * showing it. `mode` is the remote permissions: a program without an extension is told by its
 * execute bit.
 */
export function mayRunWhenOpened (name: string, mode: number): boolean {
    // Windows ignores trailing dots and spaces: "x.exe." is "x.exe"
    const trimmed = name.replace(/[. ]+$/, '')
    const dot = trimmed.lastIndexOf('.')
    if (dot <= 0) {
        // No extension, or a dotfile
        return (mode & 0o111) !== 0
    }
    return RUNNABLE_EXTENSIONS.has(trimmed.substring(dot + 1).toLowerCase())
}

function processIsAlive (pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        // EPERM: it exists, under another account
        return (error as { code?: string }).code === 'EPERM'
    }
}

/**
 * Removes temp folders of "Edit locally" that an earlier run left behind (after a crash or
 * a quit they are not cleaned up, and they may hold copies of server files). Only folders
 * named like this plugin's own, owned by the current user, untouched for a day and not in
 * use by a running window are removed. Returns how many were.
 */
export async function sweepStaleEditFolders (directory = os.tmpdir(), now = Date.now()): Promise<number> {
    let removed = 0
    const uid = process.getuid?.()
    for (const name of await fs.readdir(directory).catch(() => [] as string[])) {
        if (!TEMP_NAME.test(name)) {
            continue
        }
        const path = nodePath.join(directory, name)
        try {
            const stat = await fs.lstat(path)
            if (!stat.isDirectory() || uid !== undefined && stat.uid !== uid) {
                continue
            }
            // Saving in place touches the file, not the folder: go by the newest of them
            let newest = stat.mtimeMs
            for (const child of await fs.readdir(path)) {
                newest = Math.max(newest, (await fs.lstat(nodePath.join(path, child))).mtimeMs)
            }
            if (now - newest < STALE_AFTER) {
                continue
            }
            const owner = parseInt(await fs.readFile(nodePath.join(path, OWNER_FILE), 'utf8').catch(() => ''))
            if (owner > 0 && processIsAlive(owner)) {
                continue
            }
            await fs.rm(path, { recursive: true, force: true })
            removed++
        } catch {
            // Gone meanwhile, or not ours to read: leave it
        }
    }
    return removed
}

interface EditSession {
    directory: string
    localPath: string
    remotePath: string
    name: string
    mode: number
    watcher: FSWatcher|null
    timer: any
    upload: TransferJob<FileJob>|null
}

export interface EditDependencies {
    enqueue: (job: NewJob<FileJob>) => TransferJob<FileJob>
    /** Opens a file with the OS default application */
    open: (path: string) => void
    /**
     * Asks before a file is opened that the system may run instead of showing;
     * resolves true to open it anyway
     */
    confirmOpen: (name: string) => Promise<boolean>
    localFlavor: PathFlavor
}

/**
 * "Edit locally": downloads a remote file to a private temp folder, opens it in the default
 * application and uploads it again whenever it is saved, restoring the remote permissions.
 * Everything goes through the transfer queue; the temp folders are removed on dispose().
 */
export class LocalEditSessions {
    private sessions: EditSession[] = []
    private disposed = false

    constructor (private deps: EditDependencies) { }

    get count (): number {
        return this.sessions.length
    }

    async start (entry: FileEntry): Promise<void> {
        const localName = sanitizeName(this.deps.localFlavor, entry.name)
        if (isUnsafeName(entry.name) || isUnsafeName(localName) || localName === OWNER_FILE) {
            // The name comes from the server and becomes a local path
            throw new Error('Unsafe name')
        }
        const existing = this.sessions.find(x => x.remotePath === entry.path)
        if (existing) {
            if (await fs.stat(existing.localPath).then(() => true, () => false)) {
                // Already being edited: show it again instead of downloading over unsaved work
                await this.show(existing)
                return
            }
            // Its download never finished: start afresh
            this.sessions = this.sessions.filter(x => x !== existing)
            clearTimeout(existing.timer)
            existing.watcher?.close()
            await fs.rm(existing.directory, { recursive: true, force: true }).catch(() => null)
        }
        // One folder per file: watching the folder survives editors that replace the file on save
        const directory = await fs.mkdtemp(nodePath.join(os.tmpdir(), TEMP_PREFIX))
        // Tells the sweep of another window that this folder is in use
        await fs.writeFile(nodePath.join(directory, OWNER_FILE), String(process.pid), { mode: 0o600 }).catch(() => null)
        const session: EditSession = {
            directory,
            localPath: nodePath.join(directory, localName),
            remotePath: entry.path,
            name: entry.name,
            mode: entry.mode,
            watcher: null,
            timer: null,
            upload: null,
        }
        this.sessions.push(session)
        this.deps.enqueue({
            name: entry.name,
            size: entry.size,
            payload: {
                direction: 'download',
                source: entry.path,
                target: session.localPath,
                // Readable by this user only, and never with the server's execute bits
                privateCopy: true,
                onDone: () => {
                    this.opened(session).catch(() => null)
                },
            },
        })
    }

    /** Stops watching and deletes the temp copies */
    async dispose (): Promise<void> {
        this.disposed = true
        const sessions = this.sessions.splice(0)
        for (const session of sessions) {
            clearTimeout(session.timer)
            session.watcher?.close()
        }
        await Promise.all(sessions.map(session => fs.rm(session.directory, { recursive: true, force: true }).catch(() => null)))
    }

    /**
     * Hands the copy to the OS default application, after asking when that may run it.
     * Returns false when the user declined.
     */
    private async show (session: EditSession): Promise<boolean> {
        const localName = nodePath.basename(session.localPath)
        if ((mayRunWhenOpened(session.name, session.mode) || mayRunWhenOpened(localName, session.mode)) &&
            !await this.deps.confirmOpen(session.name)) {
            return false
        }
        if (this.disposed) {
            return false
        }
        this.deps.open(session.localPath)
        return true
    }

    private async discard (session: EditSession): Promise<void> {
        this.sessions = this.sessions.filter(x => x !== session)
        clearTimeout(session.timer)
        session.watcher?.close()
        await fs.rm(session.directory, { recursive: true, force: true }).catch(() => null)
    }

    private async opened (session: EditSession): Promise<void> {
        if (this.disposed) {
            return
        }
        // The copy may hold secrets from the server: other local users are kept out, and it is
        // not executable, before any application gets to see it. Without that it is not opened.
        try {
            await fs.chmod(session.localPath, 0o600)
        } catch {
            await this.discard(session)
            return
        }
        if (!await this.show(session)) {
            // Declined (or the tab was closed meanwhile): a copy nobody will edit is not kept
            await this.discard(session)
            return
        }
        session.timer = setTimeout(() => {
            if (this.disposed) {
                return
            }
            const fileName = nodePath.basename(session.localPath)
            try {
                session.watcher = watch(session.directory, (_event, changed) => {
                    // Some platforms do not report the name; editors' temp files are not ours
                    if (changed === null || changed === fileName) {
                        this.changed(session)
                    }
                })
                session.watcher.on('error', () => session.watcher?.close())
            } catch {
                // Without a watcher the file is simply not uploaded on save
            }
        }, WATCH_DELAY)
    }

    private changed (session: EditSession): void {
        clearTimeout(session.timer)
        session.timer = setTimeout(() => this.upload(session), SAVE_DEBOUNCE)
    }

    private async upload (session: EditSession): Promise<void> {
        if (this.disposed) {
            return
        }
        if (session.upload && (session.upload.state === 'queued' || session.upload.state === 'active')) {
            // Two uploads would write the same remote .part at once: try again when this one is through
            this.changed(session)
            return
        }
        const stat = await fs.stat(session.localPath).catch(() => null)
        if (!stat?.isFile()) {
            // Mid-save (the editor has moved the file away) or deleted
            return
        }
        session.upload = this.deps.enqueue({
            name: session.name,
            size: stat.size,
            payload: {
                direction: 'upload',
                source: session.localPath,
                target: session.remotePath,
                // The user asked for exactly this by saving: no conflict question
                presetAction: 'overwrite',
                restoreMode: session.mode,
            },
        })
    }
}
