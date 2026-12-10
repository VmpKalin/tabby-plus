import { Component } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { ProfileMeta, formatTags, parseTags } from '../profileMeta'

/** @hidden */
@Component({
    selector: 'profile-meta-modal',
    templateUrl: './profileMetaModal.component.pug',
})
export class ProfileMetaModalComponent {
    profileName = ''
    tags = ''
    notes = ''
    favorite = false

    constructor (private modalInstance: NgbActiveModal) { }

    load (meta: ProfileMeta): void {
        this.tags = formatTags(meta.tags)
        this.notes = meta.notes
        this.favorite = meta.favorite
    }

    save (): void {
        const result: ProfileMeta = {
            tags: parseTags(this.tags),
            notes: this.notes.trim(),
            favorite: this.favorite,
        }
        this.modalInstance.close(result)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }
}
