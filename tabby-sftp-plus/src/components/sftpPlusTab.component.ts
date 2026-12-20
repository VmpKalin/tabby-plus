import { Component, Injector, Input, ViewChild } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { Subscription } from 'rxjs'
import { BaseTabComponent, ConfigService, NotificationsService, PlatformService, TranslateService } from 'tabby-core'
import { SSHSession, SSHTabComponent } from 'tabby-ssh'
import { LocalEditSessions } from '../editLocally'
import { pathForDroppedFile } from '../electronApi'
import { describeError } from '../errors'
import { LocalFs } from '../fs/localFs'
import { PaneFs } from '../fs/paneFs'
import { RemoteFs } from '../fs/remoteFs'
import { FileEntry } from '../listing'
import { joinPath, parentPath, sanitizeName } from '../paths'
import { ConflictAnswer, ConflictPolicy } from '../queue/conflict'
import { expandItems } from '../queue/expand'
import { NewJob, TransferJob, TransferQueue } from '../queue/transferQueue'
import { ChecksumMode, FileJob, RemoteApi, TransferEngine } from '../transfer/engine'
import { SftpPlusConflictModalComponent } from './conflictModal.component'
import { PaneDrop, SftpPlusPaneComponent } from './pane.component'
import { SftpPlusQueueComponent } from './queue.component'

type Side = 'local'|'remote'

/**
 * Dual-pane file browser for an SSH tab: local disk on the left, the server on the right,
 * transfers at the bottom. It borrows the SSH tab's authenticated connection.
 * @hidden
 */
@Component({
    selector: 'sftp-plus-tab',
    templateUrl: './sftpPlusTab.component.pug',
    styleUrls: ['./sftpPlusTab.component.scss'],
})
export class SftpPlusTabComponent extends BaseTabComponent {
    /** The SSH tab this browser was opened from */
    @Input() sshTab: SSHTabComponent
    @ViewChild('localPane') localPane?: SftpPlusPaneComponent
    @ViewChild('remotePane') remotePane?: SftpPlusPaneComponent
    @ViewChild(SftpPlusQueueComponent) queuePanel?: SftpPlusQueueComponent

    localFs = new LocalFs()
    remoteFs: RemoteFs|null = null
    activeSide: Side = 'local'
    host = ''
    connecting = false
    /** Why the remote pane is unavailable */
    remoteMessage = ''
    sshTabClosed = false
    scanning = ''
    queue: TransferQueue<FileJob>

    private session: SSHSession|null = null
    private sessionSubscription: Subscription|null = null
    private conflicts: ConflictPolicy
    private edits: LocalEditSessions
    /** What is being dragged from one pane to the other */
    private dragged: { from: Side, entries: FileEntry[] }|null = null
    private refreshTimers = new Map<string, any>()
    private scans = 0
    /** Bumped to make the folder scans that are running give up */
    private scanGeneration = 0
    private queueRenderTimer: any = null

    constructor (
        injector: Injector,
        public config: ConfigService,
        private ngbModal: NgbModal,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        super(injector)
        this.icon = 'fas fa-folder-open'
        this.conflicts = new ConflictPolicy((info, actions) => this.askConflict(info, actions))
        const engine = new TransferEngine({
            remote: () => this.requireRemote(),
            conflicts: this.conflicts,
            checksum: () => this.checksumMode,
            localHasModes: this.localFs.hasModes,
            keepExecute: () => this.keepExecutable,
        })
        this.queue = new TransferQueue<FileJob>(engine.run, {
            concurrency: this.concurrency,
            describeError: (error, job: TransferJob<FileJob>) => {
                // What a bare "Failure" most likely means depends on which side was being written
                const described = describeError(error, job.payload.direction === 'upload' ? 'write' : 'read')
                const message = this.translate.instant(described.message)
                return described.kind === 'unknown' || described.detail === described.message ? message : `${message} (${described.detail})`
            },
            onChange: () => this.scheduleQueueRender(),
        })
        this.edits = new LocalEditSessions({
            enqueue: job => this.enqueue([job])[0],
            open: path => this.platform.openPath(path),
            confirmOpen: name => this.confirmOpen(name),
            localFlavor: this.localFs.flavor,
        })
    }

    get concurrency (): number {
        return Math.max(1, Math.min(8, Number(this.config.store.sftpPlus?.concurrency) || 2))
    }

    get showHidden (): boolean {
        return !!this.config.store.sftpPlus?.showHidden
    }

    get checksumMode (): ChecksumMode {
        const mode = this.config.store.sftpPlus?.checksum
        return mode === 'never' || mode === 'always' ? mode : 'resumed'
    }

    get keepExecutable (): boolean {
        return !!this.config.store.sftpPlus?.keepExecutable
    }

    get connected (): boolean {
        return !!this.remoteFs
    }

    ngOnInit (): void {
        const options = this.sshTab.profile.options
        this.host = options.host
        this.setTitle(`SFTP: ${this.host}`)
        this.subscribeUntilDestroyed(this.sshTab.destroyed$, () => {
            this.sshTabClosed = true
        })
        this.subscribeUntilDestroyed(this.focused$, () => this.pane(this.activeSide)?.focus())
        this.subscribeUntilDestroyed(this.destroyed$, () => this.cleanup())
        this.attach()
    }

    async canClose (): Promise<boolean> {
        if (!this.queue.busy) {
            return true
        }
        return (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Transfers are still running. Close and cancel them?'),
            detail: this.translate.instant('Partial files are kept and can be resumed later.'),
            buttons: [this.translate.instant('Close'), this.translate.instant('Keep open')],
            defaultId: 1,
            cancelId: 1,
        })).response === 0
    }

    /** True when this browser was opened from `tab` */
    belongsTo (tab: SSHTabComponent): boolean {
        return this.sshTab === tab
    }

    // --- connection ------------------------------------------------------------------------

    /** Opens SFTP on the SSH tab's current connection */
    async attach (): Promise<void> {
        const session = this.sshTab.sshSession
        if (!session?.open) {
            this.remoteMessage = this.translate.instant('The SSH session is not connected.')
            return
        }
        this.connecting = true
        // Keeps the connection up for this tab even if the terminal tab is closed
        session.ref()
        try {
            const remote = await RemoteFs.open(session)
            this.session = session
            this.sessionSubscription = remote.closed$.subscribe({
                next: () => this.sessionLost(),
                complete: () => this.sessionLost(),
            })
            this.remoteFs = remote
            this.remoteMessage = ''
            if (this.queue.paused) {
                this.queue.resume()
            }
        } catch (error) {
            session.unref()
            this.remoteMessage = `${this.translate.instant('Could not open SFTP on this connection.')} ${this.translate.instant(describeError(error).message)}`
        } finally {
            this.connecting = false
        }
    }

    /** Reconnects the SSH tab (it runs the usual authentication) and attaches to the new connection */
    async reconnect (): Promise<void> {
        if (this.sshTabClosed || this.connecting) {
            return
        }
        this.connecting = true
        try {
            // The SSH tab may already have reconnected by itself
            if (!this.sshTab.sshSession?.open || this.sshTab.sshSession === this.session) {
                await this.sshTab.reconnect()
            }
        } catch (error) {
            this.remoteMessage = `${this.translate.instant('Reconnecting failed.')} ${this.translate.instant(describeError(error).message)}`
            return
        } finally {
            this.connecting = false
        }
        await this.attach()
    }

    closeTab (): void {
        this.destroy()
    }

    // --- panes -----------------------------------------------------------------------------

    activate (side: Side): void {
        this.activeSide = side
    }

    switchSide (): void {
        this.activeSide = this.activeSide === 'local' ? 'remote' : 'local'
        this.pane(this.activeSide)?.focus()
    }

    setShowHidden (value: boolean): void {
        this.config.store.sftpPlus.showHidden = value
        this.config.save()
    }

    setConcurrency (value: number): void {
        this.config.store.sftpPlus.concurrency = value
        this.config.save()
        this.queue.setConcurrency(value)
    }

    setKeepExecutable (value: boolean): void {
        this.config.store.sftpPlus.keepExecutable = value
        this.config.save()
    }

    /** Makes the folder scans in progress stop; nothing has been queued for them yet */
    cancelScans (): void {
        this.scanGeneration++
    }

    onDragStarted (from: Side, entries: FileEntry[]): void {
        this.dragged = { from, entries }
    }

    async onDropped (side: Side, drop: PaneDrop): Promise<void> {
        if (drop.files) {
            // From the OS file manager: only the remote pane accepts these
            const entries: FileEntry[] = []
            for (const file of drop.files) {
                const path = pathForDroppedFile(file)
                if (!path) {
                    continue
                }
                try {
                    entries.push(await this.localFs.entry(path))
                } catch (error) {
                    this.notifications.error(`${file.name}: ${this.translate.instant(describeError(error, 'read').message)}`)
                }
            }
            if (!entries.length && drop.files.length) {
                this.notifications.error(this.translate.instant('Could not read the dropped files'))
            }
            await this.transfer('local', entries, drop.directory)
            return
        }
        const dragged = this.dragged
        this.dragged = null
        if (dragged && dragged.from !== side) {
            await this.transfer(dragged.from, dragged.entries, drop.directory)
        }
    }

    /** Copies entries of one side into the directory the other pane shows */
    copyToOtherSide (from: Side, entries: FileEntry[]): void {
        const target = this.pane(from === 'local' ? 'remote' : 'local')
        if (target?.fs && target.writable) {
            this.transfer(from, entries, target.path)
        } else {
            this.notifications.error(this.translate.instant('Open a folder in the other pane first'))
        }
    }

    editLocally (entry: FileEntry): void {
        this.edits.start(entry).catch(error => {
            this.notifications.error(`${entry.name}: ${this.translate.instant(describeError(error, 'write').message)}`)
        })
    }

    // --- transfers -------------------------------------------------------------------------

    /**
     * Queues the transfer of `entries` (files and folders, from side `from`) into
     * `targetDirectory` on the other side. Folders are scanned first and their
     * directory structure is created before the files are queued.
     */
    private async transfer (from: Side, entries: FileEntry[], targetDirectory: string): Promise<void> {
        const source: PaneFs|null = from === 'local' ? this.localFs : this.remoteFs
        const target: PaneFs|null = from === 'local' ? this.remoteFs : this.localFs
        if (!source || !target || !entries.length) {
            return
        }
        this.scans++
        this.scanning = this.translate.instant('Scanning folders...')
        const generation = this.scanGeneration
        const cancelled = (): boolean => generation !== this.scanGeneration
        try {
            const plan = await expandItems(entries, targetDirectory, source, {
                joinTarget: (directory, name) => joinPath(target.flavor, directory, name),
                targetName: name => sanitizeName(target.flavor, name),
                // Windows and (by default) macOS disks hold "File" and "file" as one file
                foldCase: target.kind === 'local' && (process.platform === 'win32' || process.platform === 'darwin'),
                isCancelled: cancelled,
                onProgress: found => {
                    this.scanning = `${this.translate.instant('Scanning folders...')} ${found}`
                },
            })
            for (const directory of plan.directories) {
                if (cancelled()) {
                    return
                }
                try {
                    if (!await target.exists(directory)) {
                        await target.mkdir(directory)
                    }
                } catch (error) {
                    // The files below it will fail one by one with the real reason
                    this.notifications.error(`${directory}: ${this.translate.instant(describeError(error, 'mkdir').message)}`)
                }
            }
            if (plan.skipped.length) {
                const first = plan.skipped.slice(0, 5).map(x => `${x.path}: ${this.translate.instant(x.reason)}`).join('\n')
                this.notifications.info(`${plan.skipped.length} ${this.translate.instant('items were left out')}`, first)
            }
            // "Apply to all" belongs to one batch
            if (!this.queue.busy) {
                this.conflicts.reset()
            }
            this.enqueue(plan.files.map(file => ({
                name: file.name,
                size: file.size,
                payload: {
                    direction: from === 'local' ? 'upload' : 'download',
                    source: file.source,
                    target: file.target,
                    onDone: finalPath => this.scheduleRefresh(target.kind, parentPath(target.flavor, finalPath) ?? ''),
                },
            })))
            if (plan.directories.length) {
                this.scheduleRefresh(target.kind, targetDirectory)
            }
        } catch (error) {
            if (!cancelled()) {
                this.notifications.error(this.translate.instant(describeError(error, 'list').message))
            }
        } finally {
            if (--this.scans === 0) {
                this.scanning = ''
            }
        }
    }

    private enqueue (jobs: NewJob<FileJob>[]): TransferJob<FileJob>[] {
        return this.queue.add(jobs)
    }

    /** Small files finish hundreds of times a second: repaint the list once for all of them */
    private scheduleQueueRender (): void {
        if (this.queueRenderTimer === null) {
            this.queueRenderTimer = setTimeout(() => {
                this.queueRenderTimer = null
                this.queuePanel?.render()
            }, 50)
        }
    }

    /** Refreshes a pane showing `directory`, once, shortly after the last file landed there */
    private scheduleRefresh (side: Side, directory: string): void {
        const key = `${side}:${directory}`
        clearTimeout(this.refreshTimers.get(key))
        this.refreshTimers.set(key, setTimeout(() => {
            this.refreshTimers.delete(key)
            this.pane(side)?.refreshIfShowing(directory)
        }, 500))
    }

    private async askConflict (info: Parameters<ConflictPolicy['resolve']>[0], actions: string[]): Promise<ConflictAnswer|null> {
        const modal = this.ngbModal.open(SftpPlusConflictModalComponent, { backdrop: 'static' })
        modal.componentInstance.info = info
        modal.componentInstance.actions = actions
        modal.componentInstance.remaining = this.queue.stats().pending - 1
        return modal.result.catch(() => null)
    }

    private async confirmOpen (name: string): Promise<boolean> {
        return (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Open "{name}" with its default application?', { name }),
            detail: this.translate.instant('The system may run this file instead of opening it in an editor. It comes from the server: open it only if you trust what it does.'),
            buttons: [this.translate.instant('Open anyway'), this.translate.instant('Cancel')],
            defaultId: 1,
            cancelId: 1,
        })).response === 0
    }

    private requireRemote (): RemoteApi {
        if (!this.remoteFs) {
            throw new Error('The connection was lost')
        }
        return this.remoteFs
    }

    private pane (side: Side): SftpPlusPaneComponent|undefined {
        return side === 'local' ? this.localPane : this.remotePane
    }

    private sessionLost (): void {
        if (!this.remoteFs) {
            return
        }
        this.remoteFs = null
        this.releaseSession()
        this.remoteMessage = this.translate.instant('The connection was closed.')
        // Queued jobs would only fail one after another; they continue after a reconnect
        this.queue.pause()
        if (this.activeSide === 'remote') {
            this.activeSide = 'local'
        }
    }

    private releaseSession (): void {
        this.sessionSubscription?.unsubscribe()
        this.sessionSubscription = null
        const session = this.session
        this.session = null
        // Pairs with ref() in attach(); tabby-ssh closes the connection when nobody holds it
        session?.unref()
    }

    private cleanup (): void {
        this.cancelScans()
        this.queue.cancelAll()
        clearTimeout(this.queueRenderTimer)
        for (const timer of this.refreshTimers.values()) {
            clearTimeout(timer)
        }
        this.edits.dispose()
        this.remoteFs = null
        this.releaseSession()
    }
}
