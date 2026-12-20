import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { describeError } from '../errors'
import { PaneFs, removeRecursive } from '../fs/paneFs'
import { FileEntry } from '../listing'

const LISTED = 12

/** Folders that a delete empties; a link to a folder is removed as the link it is */
export function countFolders (entries: FileEntry[]): number {
    return entries.filter(x => x.isDirectory && !x.isSymlink).length
}

/**
 * Confirms a permanent delete, listing what will go, then shows progress while it runs.
 * @hidden
 */
@Component({
    templateUrl: './deleteModal.component.pug',
})
export class SftpPlusDeleteModalComponent {
    @Input() entries: FileEntry[] = []
    @Input() fs: PaneFs
    /** Where the items are, as the user knows it: "host:/path" on the server, the folder locally */
    @Input() location = ''
    running = false
    current = ''
    error = ''
    removed = 0
    private cancelled = false

    constructor (private modalInstance: NgbActiveModal) { }

    get listed (): FileEntry[] {
        return this.entries.slice(0, LISTED)
    }

    get more (): number {
        return Math.max(0, this.entries.length - LISTED)
    }

    get folderCount (): number {
        return countFolders(this.entries)
    }

    async confirm (): Promise<void> {
        this.running = true
        this.error = ''
        try {
            this.removed += await removeRecursive(this.fs, this.entries, {
                onProgress: path => {
                    this.current = path
                },
                isCancelled: () => this.cancelled,
            })
            this.modalInstance.close(this.removed)
        } catch (error) {
            this.error = `${this.current}: ${describeError(error, 'delete').message}`
            this.running = false
        }
    }

    cancel (): void {
        if (this.running) {
            // The walk stops at the next item; what is gone is gone, so the caller refreshes
            this.cancelled = true
        } else {
            this.modalInstance.close(this.removed)
        }
    }
}
