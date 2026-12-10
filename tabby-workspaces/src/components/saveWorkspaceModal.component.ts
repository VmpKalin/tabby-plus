import { Component, ElementRef, Input, ViewChild } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import { normalizeName } from '../model/workspaces'
import { CaptureScope } from '../services/workspaces.service'

export interface SaveWorkspaceRequest {
    name: string
    scope: CaptureScope
    withCommands: boolean
}

/** @hidden */
@Component({
    templateUrl: './saveWorkspaceModal.component.pug',
})
export class SaveWorkspaceModalComponent {
    @Input() tabCount = 0
    @Input() hasActiveTab = false
    @ViewChild('input') input: ElementRef

    name = ''
    scope: CaptureScope = 'all'
    withCommands = false

    constructor (private modalInstance: NgbActiveModal) { }

    ngOnInit (): void {
        setTimeout(() => {
            this.input.nativeElement.focus()
        })
    }

    get valid (): boolean {
        return !!normalizeName(this.name)
    }

    save (): void {
        if (!this.valid) {
            return
        }
        const request: SaveWorkspaceRequest = {
            name: normalizeName(this.name),
            scope: this.scope,
            withCommands: this.withCommands,
        }
        this.modalInstance.close(request)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }
}
