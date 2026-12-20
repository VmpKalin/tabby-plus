import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, HostBinding, Input, NgZone, OnChanges, OnDestroy, AfterViewInit, Output, SimpleChanges, ViewChild } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { MenuItemOptions, NotificationsService, PlatformService, PromptModalComponent, TranslateService } from 'tabby-core'
import { canTrash, trashItem } from '../electronApi'
import { describeError, Operation } from '../errors'
import { PaneFs, chmodEntries } from '../fs/paneFs'
import { DisplayRow, FileEntry, SortColumn, SortOrder, buildRows, formatSize } from '../listing'
import { Breadcrumb, DRIVES_ROOT, breadcrumbs, invalidNameReason, joinPath, normalizeInput, parentPath } from '../paths'
import { ListSelection } from '../selection'
import { VisibleRange, scrollTopToReveal, visibleRange } from '../virtualScroll'
import { ChmodResult, SftpPlusChmodModalComponent } from './chmodModal.component'
import { SftpPlusDeleteModalComponent, countFolders } from './deleteModal.component'

/** Must match the row height in pane.component.scss */
export const ROW_HEIGHT = 26

/** Drag type per pane kind: during dragover only the type list is readable, not the data */
export function dragType (kind: 'local'|'remote'): string {
    return `application/x-tabby-sftp-plus-${kind}`
}

export interface PaneDrop {
    /** Files from the OS file manager; absent for a drag from the other pane */
    files?: File[]
    directory: string
}

interface VisibleRow {
    row: DisplayRow
    index: number
    selected: boolean
    cursor: boolean
    dropTarget: boolean
}

/** @hidden */
@Component({
    selector: 'sftp-plus-pane',
    templateUrl: './pane.component.pug',
    styleUrls: ['./pane.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SftpPlusPaneComponent implements OnChanges, AfterViewInit, OnDestroy {
    @Input() fs: PaneFs|null = null
    @Input() title = ''
    @HostBinding('class.active') @Input() active = false
    @Input() showHidden = false
    /** Shown instead of the list when there is no file system (connection lost) */
    @Input() unavailable = ''
    /** Label of the "copy to the other pane" action: Upload or Download */
    @Input() copyLabel = ''
    /** Whether the other pane can take a copy right now */
    @Input() canCopy = true
    @Input() canEditLocally = false
    @Output() activated = new EventEmitter<void>()
    @Output() copyRequested = new EventEmitter<FileEntry[]>()
    @Output() dragStarted = new EventEmitter<FileEntry[]>()
    @Output() dropped = new EventEmitter<PaneDrop>()
    @Output() switchPane = new EventEmitter<void>()
    @Output() editRequested = new EventEmitter<FileEntry>()
    @Output() showHiddenChange = new EventEmitter<boolean>()
    @ViewChild('viewport', { 'static': true }) viewport: ElementRef<HTMLElement>

    @ViewChild('filterInput') set filterInput (input: ElementRef<HTMLInputElement>|undefined) {
        input?.nativeElement.focus()
    }

    @ViewChild('pathInput') set pathInput (input: ElementRef<HTMLInputElement>|undefined) {
        input?.nativeElement.select()
    }

    path = ''
    crumbs: Breadcrumb[] = []
    rows: DisplayRow[] = []
    visible: VisibleRow[] = []
    range: VisibleRange = { start: 0, end: 0, offset: 0, totalHeight: 0 }
    loading = false
    order: SortOrder = { column: 'name', ascending: true }
    filterText = ''
    showFilter = false
    editingPath: string|null = null
    selection = new ListSelection()
    status = ''
    dragOver = false

    private entries: FileEntry[] = []
    private home = ''
    private generation = 0
    private dropIndex = -1
    /** A plain click on an already selected row: applied on mouseup so that it can start a drag instead */
    private deferredClick = -1
    private resizeObserver: ResizeObserver|null = null
    private onScroll = (): void => this.updateRange(true)

    constructor (
        private cdr: ChangeDetectorRef,
        private zone: NgZone,
        private ngbModal: NgbModal,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    get isRoot (): boolean {
        return !this.fs || parentPath(this.fs.flavor, this.path) === null
    }

    get rootLabel (): string {
        return this.fs?.flavor === 'win32' ? this.translate.instant('This PC') : '/'
    }

    get rootPath (): string {
        return this.fs?.flavor === 'win32' ? DRIVES_ROOT : '/'
    }

    /** Whether the current directory can hold files (the Windows drive list cannot) */
    get writable (): boolean {
        return !!this.fs && !(this.fs.flavor === 'win32' && this.path === DRIVES_ROOT)
    }

    ngAfterViewInit (): void {
        const element = this.viewport.nativeElement
        // Scrolling must not run a change detection pass over the whole app per frame
        this.zone.runOutsideAngular(() => {
            element.addEventListener('scroll', this.onScroll, { passive: true })
            this.resizeObserver = new ResizeObserver(() => this.updateRange(true))
            this.resizeObserver.observe(element)
        })
    }

    ngOnChanges (changes: SimpleChanges): void {
        if ('fs' in changes) {
            if (this.fs) {
                this.start()
            } else if (!changes.fs.firstChange) {
                // (On the first change there is nothing to clear, and the view does not exist yet)
                this.generation++
                this.loading = false
                this.entries = []
                this.rebuild([])
            }
        } else if ('showHidden' in changes) {
            this.rebuild(this.selectedNames())
        }
    }

    ngOnDestroy (): void {
        this.viewport.nativeElement.removeEventListener('scroll', this.onScroll)
        this.resizeObserver?.disconnect()
    }

    focus (): void {
        this.viewport.nativeElement.focus({ preventScroll: true })
    }

    selectedEntries (): FileEntry[] {
        return this.selection.indexes()
            .map(i => this.rows[i] as DisplayRow|undefined)
            .filter((row): row is DisplayRow => !!row)
            .map(row => row.entry)
    }

    /** Reloads the current directory, keeping the selection where the names still exist */
    async refresh (): Promise<void> {
        if (this.fs) {
            await this.navigate(this.path, this.selectedNames(), true)
        }
    }

    /** Reloads only if this pane shows `directory` (after a transfer or an operation there) */
    refreshIfShowing (directory: string): void {
        if (this.fs && this.path === directory && !this.loading) {
            this.refresh()
        }
    }

    async navigate (target: string, select: string[] = [], keepScroll = false): Promise<boolean> {
        const fs = this.fs
        if (!fs) {
            return false
        }
        const generation = ++this.generation
        this.loading = true
        this.cdr.markForCheck()
        const entries = await fs.list(target).catch(error => {
            if (generation === this.generation) {
                this.loading = false
                this.reportError(error, 'list', target)
                this.cdr.markForCheck()
            }
            return null
        })
        if (!entries) {
            return false
        }
        if (generation !== this.generation) {
            // A newer navigation overtook this one
            return false
        }
        this.loading = false
        this.path = target
        this.crumbs = breadcrumbs(fs.flavor, target)
        this.entries = entries
        if (!keepScroll) {
            this.filterText = ''
            this.showFilter = false
            this.viewport.nativeElement.scrollTop = 0
        }
        this.rebuild(select)
        return true
    }

    goUp (): void {
        if (!this.fs) {
            return
        }
        const parent = parentPath(this.fs.flavor, this.path)
        if (parent !== null) {
            // Land on the folder we came out of
            const from = this.crumbs[this.crumbs.length - 1]?.name
            this.navigate(parent, from ? [from] : [])
        }
    }

    goHome (): void {
        this.navigate(this.home)
    }

    sortBy (column: SortColumn): void {
        this.order = { column, ascending: this.order.column === column ? !this.order.ascending : true }
        this.rebuild(this.selectedNames())
    }

    onFilterChange (): void {
        this.rebuild(this.selectedNames())
    }

    toggleFilter (): void {
        this.showFilter = !this.showFilter
        if (!this.showFilter && this.filterText) {
            this.filterText = ''
            this.rebuild(this.selectedNames())
        }
        if (!this.showFilter) {
            this.focus()
        }
    }

    toggleHidden (): void {
        this.showHiddenChange.emit(!this.showHidden)
    }

    editPath (): void {
        this.editingPath = this.path
    }

    async confirmPath (): Promise<void> {
        if (this.editingPath === null || !this.fs) {
            return
        }
        const target = normalizeInput(this.fs.flavor, this.editingPath, this.path, this.home)
        this.editingPath = null
        await this.navigate(target)
        this.focus()
    }

    trackRow (_index: number, item: VisibleRow): string {
        return item.row.entry.path
    }

    // --- mouse -----------------------------------------------------------------------------

    onMouseDown (event: MouseEvent): void {
        this.activated.emit()
        if (event.button !== 0) {
            return
        }
        const index = this.indexAt(event)
        if (index < 0) {
            this.selection.clear()
            this.refreshVisible()
            return
        }
        const toggle = event.ctrlKey || event.metaKey
        if (!toggle && !event.shiftKey && this.selection.has(index)) {
            this.deferredClick = index
            return
        }
        this.deferredClick = -1
        this.selection.click(index, { toggle, range: event.shiftKey })
        this.refreshVisible()
    }

    onMouseUp (event: MouseEvent): void {
        if (event.button === 0 && this.deferredClick >= 0 && this.indexAt(event) === this.deferredClick) {
            this.selection.click(this.deferredClick)
            this.refreshVisible()
        }
        this.deferredClick = -1
    }

    onDoubleClick (event: MouseEvent): void {
        const index = this.indexAt(event)
        if (index >= 0) {
            this.open(this.rows[index].entry)
        }
    }

    onContextMenu (event: MouseEvent): void {
        event.preventDefault()
        this.activated.emit()
        const index = this.indexAt(event)
        if (index >= 0) {
            this.selection.contextClick(index)
        } else {
            this.selection.clear()
        }
        this.refreshVisible()
        this.platform.popupContextMenu(this.buildMenu(), event)
    }

    // --- keyboard --------------------------------------------------------------------------

    onKeyDown (event: KeyboardEvent): void {
        if (!this.fs) {
            return
        }
        const mod = event.ctrlKey || event.metaKey
        const page = Math.max(1, Math.floor(this.viewport.nativeElement.clientHeight / ROW_HEIGHT) - 1)
        const range = event.shiftKey
        let handled = true
        switch (event.key) {
            case 'ArrowDown': this.moveCursor(1, range); break
            case 'ArrowUp': this.moveCursor(-1, range); break
            case 'PageDown': this.moveCursor(page, range); break
            case 'PageUp': this.moveCursor(-page, range); break
            case 'Home': this.moveCursor(-this.rows.length, range); break
            case 'End': this.moveCursor(this.rows.length, range); break
            case 'Enter': this.openCursor(); break
            case 'Backspace':
                // Cmd+Backspace is "delete" on a Mac keyboard, which has no Delete key
                if (event.metaKey) {
                    this.deleteSelected()
                } else {
                    this.goUp()
                }
                break
            case 'Delete': this.deleteSelected(); break
            case 'F2': this.renameSelected(); break
            case 'F5': this.requestCopy(); break
            case 'F7': this.createFolder(); break
            case 'Tab': this.switchPane.emit(); break
            case 'Escape':
                if (this.showFilter) {
                    this.toggleFilter()
                } else {
                    this.selection.clear()
                    this.refreshVisible()
                }
                break
            case 'a':
            case 'A':
                if (mod) {
                    this.selection.selectAll(this.rows.length)
                    this.refreshVisible()
                } else {
                    handled = false
                }
                break
            case 'r':
            case 'R':
                if (mod) {
                    this.refresh()
                } else {
                    handled = false
                }
                break
            case 'f':
            case 'F':
                if (mod) {
                    this.showFilter = true
                } else {
                    handled = false
                }
                break
            default:
                handled = false
        }
        if (handled) {
            // Keep Tabby's global hotkeys (and the browser's focus traversal) out of it
            event.preventDefault()
            event.stopPropagation()
        }
    }

    // --- drag and drop ---------------------------------------------------------------------

    onDragStart (event: DragEvent): void {
        const index = this.indexAt(event)
        if (index < 0 || !this.fs || !event.dataTransfer) {
            event.preventDefault()
            return
        }
        this.deferredClick = -1
        if (!this.selection.has(index)) {
            this.selection.click(index)
            this.refreshVisible()
        }
        const entries = this.selectedEntries().filter(x => !x.isDrive)
        if (!entries.length) {
            event.preventDefault()
            return
        }
        event.dataTransfer.setData(dragType(this.fs.kind), String(entries.length))
        event.dataTransfer.effectAllowed = 'copy'
        this.dragStarted.emit(entries)
    }

    onDragOver (event: DragEvent): void {
        if (!this.acceptsDrag(event)) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer!.dropEffect = 'copy'
        const index = this.indexAt(event)
        const dropIndex = index >= 0 && this.rows[index].entry.isDirectory ? index : -1
        if (!this.dragOver || dropIndex !== this.dropIndex) {
            this.dragOver = true
            this.dropIndex = dropIndex
            this.refreshVisible()
        }
    }

    onDragLeave (event: DragEvent): void {
        // dragleave also fires when moving between child elements
        if (!this.viewport.nativeElement.contains(event.relatedTarget as Node|null)) {
            this.clearDrag()
        }
    }

    onDrop (event: DragEvent): void {
        if (!this.acceptsDrag(event)) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        const directory = this.dropIndex >= 0 ? this.rows[this.dropIndex].entry.path : this.path
        const fromOS = !event.dataTransfer!.types.includes(dragType(this.fs!.kind === 'local' ? 'remote' : 'local'))
        this.clearDrag()
        this.activated.emit()
        this.dropped.emit(fromOS ? { files: Array.from(event.dataTransfer!.files), directory } : { directory })
    }

    // --- operations ------------------------------------------------------------------------

    async open (entry: FileEntry): Promise<void> {
        if (entry.isDirectory) {
            await this.navigate(entry.path)
        } else if (this.fs?.kind === 'local') {
            this.platform.openPath(entry.path)
        } else if (this.canCopy) {
            this.copyRequested.emit([entry])
        }
    }

    requestCopy (): void {
        const entries = this.selectedEntries().filter(x => !x.isDrive)
        if (entries.length && this.canCopy) {
            this.copyRequested.emit(entries)
        }
    }

    async createFolder (): Promise<void> {
        const fs = this.fs
        if (!fs || !this.writable) {
            return
        }
        const name = await this.promptName(this.translate.instant('Name of the new folder'), '')
        if (name === null) {
            return
        }
        const directory = this.path
        try {
            await fs.mkdir(joinPath(fs.flavor, directory, name))
        } catch (error) {
            this.reportError(error, 'mkdir', name)
            return
        }
        if (this.path === directory) {
            await this.navigate(directory, [name], true)
        }
    }

    async renameSelected (): Promise<void> {
        const fs = this.fs
        const entry = this.cursorEntry()
        if (!fs || !entry || entry.isDrive) {
            return
        }
        const name = await this.promptName(this.translate.instant('New name'), entry.name)
        if (name === null || name === entry.name) {
            return
        }
        const directory = this.path
        const target = joinPath(fs.flavor, directory, name)
        try {
            // SFTP v3 rename may silently replace on some servers: never rely on it
            if (name.toLowerCase() !== entry.name.toLowerCase() && await fs.exists(target)) {
                this.notifications.error(this.translate.instant('A file or folder with this name already exists'))
                return
            }
            await fs.rename(entry.path, target)
        } catch (error) {
            this.reportError(error, 'rename', entry.name)
            return
        }
        if (this.path === directory) {
            await this.navigate(directory, [name], true)
        }
    }

    async deleteSelected (): Promise<void> {
        const fs = this.fs
        const entries = this.selectedEntries().filter(x => !x.isDrive)
        if (!fs || !entries.length) {
            return
        }
        if (fs.kind === 'local' && canTrash()) {
            await this.trash(entries)
        } else {
            const modal = this.ngbModal.open(SftpPlusDeleteModalComponent)
            modal.componentInstance.entries = entries
            modal.componentInstance.fs = fs
            // The remote pane's title is the host
            modal.componentInstance.location = fs.kind === 'remote' ? `${this.title}:${this.path}` : this.path
            await modal.result.catch(() => null)
        }
        await this.refresh()
        this.focus()
    }

    async changePermissions (): Promise<void> {
        const fs = this.fs
        const entries = this.selectedEntries().filter(x => !x.isDrive)
        if (!fs?.hasModes || !entries.length) {
            return
        }
        const modal = this.ngbModal.open(SftpPlusChmodModalComponent)
        modal.componentInstance.entries = entries
        const result: ChmodResult|null = await modal.result.catch(() => null)
        if (!result) {
            return
        }
        let current = ''
        this.status = this.translate.instant('Changing permissions...')
        this.cdr.markForCheck()
        try {
            await chmodEntries(fs, entries, result.mode, result.recursive, {
                onProgress: path => {
                    current = path
                },
            })
        } catch (error) {
            this.reportError(error, 'chmod', current)
        }
        await this.refresh()
        this.focus()
    }

    copyPath (): void {
        const entry = this.cursorEntry()
        this.platform.setClipboard({ text: entry ? entry.path : this.path })
    }

    // --- internals -------------------------------------------------------------------------

    private async start (): Promise<void> {
        const fs = this.fs!
        this.loading = true
        this.cdr.markForCheck()
        this.home = await fs.home().catch(() => fs.flavor === 'win32' ? DRIVES_ROOT : '/')
        if (this.fs !== fs) {
            return
        }
        // After a reconnect the pane comes back where it was
        const candidates = [this.path || this.home, this.home, fs.flavor === 'win32' ? DRIVES_ROOT : '/']
        for (const candidate of candidates) {
            if (await this.navigate(candidate) || this.fs !== fs) {
                return
            }
        }
    }

    private async trash (entries: FileEntry[]): Promise<void> {
        const message = entries.length === 1
            ? this.translate.instant('Move "{name}" to the trash?', { name: entries[0].name })
            : this.translate.instant('Move {count} items to the trash?', { count: entries.length })
        const folders = countFolders(entries)
        const detail = [
            `${this.translate.instant('From')} ${this.path}`,
            entries.slice(0, 12).map(x => x.name).join('\n') + (entries.length > 12 ? '\n...' : ''),
        ]
        if (folders) {
            detail.push(`${this.translate.instant('Folders among the selected items, moved with everything inside them:')} ${folders}`)
        }
        const answer = await this.platform.showMessageBox({
            type: 'warning',
            message,
            detail: detail.join('\n\n'),
            buttons: [this.translate.instant('Move to trash'), this.translate.instant('Cancel')],
            // Enter must not delete
            defaultId: 1,
            cancelId: 1,
        })
        if (answer.response !== 0) {
            return
        }
        for (const entry of entries) {
            try {
                await trashItem(entry.path)
            } catch (error) {
                this.reportError(error, 'delete', entry.name)
                return
            }
        }
    }

    private async promptName (prompt: string, value: string): Promise<string|null> {
        const modal = this.ngbModal.open(PromptModalComponent)
        modal.componentInstance.prompt = prompt
        modal.componentInstance.value = value
        const name: string|undefined = (await modal.result.catch(() => null))?.value?.trim()
        this.focus()
        if (!name || !this.fs) {
            return null
        }
        const reason = invalidNameReason(this.fs.flavor, name)
        if (reason) {
            this.notifications.error(this.translate.instant(reason))
            return null
        }
        return name
    }

    private buildMenu (): MenuItemOptions[] {
        const fs = this.fs
        if (!fs) {
            return []
        }
        const entries = this.selectedEntries().filter(x => !x.isDrive)
        const single = entries.length === 1 ? entries[0] : null
        const items: MenuItemOptions[] = []
        const t = (text: string): string => this.translate.instant(text)
        if (single) {
            items.push({ label: t('Open'), click: () => this.open(single) })
        }
        if (entries.length) {
            items.push({ label: t(this.copyLabel), enabled: this.canCopy, click: () => this.requestCopy() })
            if (single && !single.isDirectory && this.canEditLocally) {
                items.push({ label: t('Edit locally'), click: () => this.editRequested.emit(single) })
            }
            items.push({ type: 'separator' })
            if (single) {
                items.push({ label: t('Rename'), click: () => this.renameSelected() })
            }
            items.push({ label: t('Delete'), click: () => this.deleteSelected() })
            if (fs.hasModes) {
                items.push({ label: t('Permissions...'), click: () => this.changePermissions() })
            }
            items.push({ type: 'separator' })
        }
        items.push({ label: t('New folder'), enabled: this.writable, click: () => this.createFolder() })
        items.push({ label: t('Copy path'), click: () => this.copyPath() })
        if (fs.kind === 'local' && single) {
            items.push({ label: t('Show in file manager'), click: () => this.platform.showItemInFolder(single.path) })
        }
        items.push({ type: 'separator' })
        items.push({ label: t('Show hidden files'), type: 'checkbox', checked: this.showHidden, click: () => this.toggleHidden() })
        items.push({ label: t('Refresh'), click: () => this.refresh() })
        return items
    }

    private acceptsDrag (event: DragEvent): boolean {
        const types = event.dataTransfer?.types
        if (!types || !this.fs || !this.writable) {
            return false
        }
        if (types.includes(dragType(this.fs.kind === 'local' ? 'remote' : 'local'))) {
            return true
        }
        // From the OS file manager: only an upload makes sense
        return this.fs.kind === 'remote' && types.includes('Files') && !types.includes(dragType('remote'))
    }

    private clearDrag (): void {
        if (this.dragOver || this.dropIndex >= 0) {
            this.dragOver = false
            this.dropIndex = -1
            this.refreshVisible()
        }
    }

    private indexAt (event: Event): number {
        const element = event.target instanceof Element ? event.target.closest('[data-index]') : null
        return element ? parseInt(element.getAttribute('data-index')!) : -1
    }

    private cursorEntry (): FileEntry|null {
        return (this.rows[this.selection.cursor] as DisplayRow|undefined)?.entry ?? null
    }

    private openCursor (): void {
        const entry = this.cursorEntry()
        if (entry) {
            this.open(entry)
        }
    }

    private moveCursor (delta: number, range: boolean): void {
        this.selection.move(delta, this.rows.length, { range })
        const element = this.viewport.nativeElement
        if (this.selection.cursor >= 0) {
            element.scrollTop = scrollTopToReveal(this.selection.cursor, element.scrollTop, element.clientHeight, ROW_HEIGHT)
        }
        this.updateRange(false)
    }

    private selectedNames (): string[] {
        return this.selectedEntries().map(x => x.name)
    }

    /** Sorting and filtering happen here, once per change - never while scrolling */
    private rebuild (select: string[]): void {
        this.rows = buildRows(this.entries, { text: this.showFilter ? this.filterText : '', showHidden: this.showHidden }, this.order)
        const wanted = new Set(select)
        const indexes: number[] = []
        if (wanted.size) {
            this.rows.forEach((row, index) => {
                if (wanted.has(row.entry.name)) {
                    indexes.push(index)
                }
            })
        }
        this.selection.set(indexes)
        if (indexes.length) {
            const element = this.viewport.nativeElement
            element.scrollTop = scrollTopToReveal(indexes[0], element.scrollTop, element.clientHeight, ROW_HEIGHT)
        }
        this.updateRange(false)
    }

    private updateRange (detect: boolean): void {
        const element = this.viewport.nativeElement
        const range = visibleRange(element.scrollTop, element.clientHeight, ROW_HEIGHT, this.rows.length)
        if (detect && range.start === this.range.start && range.end === this.range.end && range.totalHeight === this.range.totalHeight) {
            return
        }
        this.range = range
        this.refreshVisible(detect)
    }

    private refreshVisible (detect = false): void {
        const visible: VisibleRow[] = []
        for (let index = this.range.start; index < this.range.end && index < this.rows.length; index++) {
            visible.push({
                row: this.rows[index],
                index,
                selected: this.selection.has(index),
                cursor: this.selection.cursor === index,
                dropTarget: this.dropIndex === index,
            })
        }
        this.visible = visible
        if (detect) {
            // Called from outside Angular's zone (scroll, resize): update just this pane
            this.cdr.detectChanges()
        } else {
            // Selection or contents changed (scrolling alone does not change the status line)
            this.updateStatus()
            this.cdr.markForCheck()
        }
    }

    private updateStatus (): void {
        const total = this.rows.length
        const hiddenCount = this.entries.length - total
        let status = `${total} ${this.translate.instant(total === 1 ? 'item' : 'items')}`
        if (hiddenCount > 0) {
            status += ` (${hiddenCount} ${this.translate.instant('not shown')})`
        }
        if (this.selection.size) {
            const selected = this.selectedEntries()
            const bytes = selected.reduce((sum, entry) => sum + (entry.isDirectory ? 0 : entry.size), 0)
            status += ` - ${selected.length} ${this.translate.instant('selected')}`
            if (bytes) {
                status += `, ${formatSize(bytes)}`
            }
        }
        this.status = status
    }

    private reportError (error: unknown, operation: Operation, subject: string): void {
        const described = describeError(error, operation)
        this.notifications.error(`${subject}: ${this.translate.instant(described.message)}`, described.detail === described.message ? undefined : described.detail)
    }
}
