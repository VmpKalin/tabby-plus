import { promises as fs, watch, FSWatcher } from 'fs'
import * as os from 'os'
import * as nodePath from 'path'
import { FileEntry } from './listing'
import { PathFlavor, sanitizeName } from './paths'
import { NewJob, TransferJob } from './queue/transferQueue'
import { FileJob } from './transfer/engine'

/** Editors write in bursts (truncate, write, rename): wait until the file has been quiet this long */
const SAVE_DEBOUNCE = 1000
/** Opening the file touches it; changes right after the download are not saves */
const WATCH_DELAY = 1000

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
        const existing = this.sessions.find(x => x.remotePath === entry.path)
        if (existing) {
            if (await fs.stat(existing.localPath).then(() => true, () => false)) {
                // Already being edited: show it again instead of downloading over unsaved work
                this.deps.open(existing.localPath)
                return
            }
            // Its download never finished: start afresh
            this.sessions = this.sessions.filter(x => x !== existing)
            clearTimeout(existing.timer)
            existing.watcher?.close()
            await fs.rm(existing.directory, { recursive: true, force: true }).catch(() => null)
        }
        // One folder per file: watching the folder survives editors that replace the file on save
        const directory = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'tabby-sftp-plus-'))
        const session: EditSession = {
            directory,
            localPath: nodePath.join(directory, sanitizeName(this.deps.localFlavor, entry.name)),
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
                onDone: () => this.opened(session),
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

    private opened (session: EditSession): void {
        if (this.disposed) {
            return
        }
        // The copy may hold secrets from the server: keep other local users out
        fs.chmod(session.localPath, 0o600).catch(() => null)
        this.deps.open(session.localPath)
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
