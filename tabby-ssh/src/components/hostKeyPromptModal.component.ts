/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { HostKeyCheckResult, KnownHostEntryRef } from '../knownHosts/knownHostsFormat'

/**
 * `save` and `once` are only ever produced for a key that is not blocked;
 * `settings` asks the caller to open Settings -> SSH and changes nothing by itself.
 */
export type HostKeyPromptResult = 'save'|'once'|'cancel'|'settings'

/** @hidden */
@Component({
    templateUrl: './hostKeyPromptModal.component.pug',
})
export class HostKeyPromptModalComponent {
    @Input() host: string
    @Input() port: number
    @Input() check: HostKeyCheckResult
    @Input() canSave = true
    @Input() userFile = ''
    @Input() legacyLabel = ''

    constructor (
        private modalInstance: NgbActiveModal,
    ) { }

    /** A changed or revoked key: the dialog only informs, it offers no way to connect */
    get isBlocked (): boolean {
        return this.check.status !== 'unknown' && this.check.status !== 'new-key-type'
    }

    get endpoint (): string {
        return this.port === 22 ? this.host : `${this.host}:${this.port}`
    }

    get knownTypes (): string {
        return [...new Set(this.check.otherTypes.map(x => x.keyType))].join(', ')
    }

    describeSource (entry: KnownHostEntryRef): string {
        return entry.file === null ? this.legacyLabel : `${entry.file}:${entry.lineNumber}`
    }

    acceptOnce () {
        if (!this.isBlocked) {
            this.modalInstance.close('once')
        }
    }

    acceptAndSave () {
        if (!this.isBlocked && this.canSave) {
            this.modalInstance.close('save')
        }
    }

    openSettings () {
        this.modalInstance.close('settings')
    }

    cancel () {
        this.modalInstance.close('cancel')
    }
}
