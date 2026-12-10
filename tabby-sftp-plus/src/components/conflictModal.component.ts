import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { formatSize, formatTime } from '../listing'
import { ConflictAction, ConflictAnswer, ConflictInfo } from '../queue/conflict'

/** @hidden */
@Component({
    templateUrl: './conflictModal.component.pug',
})
export class SftpPlusConflictModalComponent {
    @Input() info: ConflictInfo
    @Input() actions: ConflictAction[] = []
    /** How many more transfers are waiting; "apply to all" only makes sense with some */
    @Input() remaining = 0
    applyToAll = false

    constructor (private modalInstance: NgbActiveModal) { }

    get sourceText (): string {
        return this.describe(this.info.sourceSize, this.info.sourceModified)
    }

    get targetText (): string {
        return this.info.targetSize === null ? '' : this.describe(this.info.targetSize, this.info.targetModified)
    }

    get partText (): string {
        if (this.info.partSize === null) {
            return ''
        }
        const percent = this.info.sourceSize > 0 ? Math.floor(this.info.partSize * 100 / this.info.sourceSize) : 0
        return `${formatSize(this.info.partSize)} (${percent}%)`
    }

    has (action: ConflictAction): boolean {
        return this.actions.includes(action)
    }

    choose (action: ConflictAction): void {
        const answer: ConflictAnswer = { action, applyToAll: this.applyToAll }
        this.modalInstance.close(answer)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }

    private describe (size: number, modified?: number): string {
        return modified ? `${formatSize(size)}, ${formatTime(modified)}` : formatSize(size)
    }
}
