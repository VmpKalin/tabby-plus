import { Component } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import { TunnelsService } from '../services/tunnels.service'

/**
 * The quick list: every tunnel with its switch.
 * @hidden
 */
@Component({
    template: `
        <div class="modal-header">
            <h3 class="m-0" translate>Tunnels</h3>
        </div>
        <div class="modal-body">
            <div class="text-muted" *ngIf="!count" translate>No tunnels yet. A tunnel is a saved SSH port forward you can switch on without opening a terminal tab.</div>
            <tunnels-list *ngIf="count" [compact]="true"></tunnels-list>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary me-auto" (click)="manage()" translate>Manage tunnels…</button>
            <button class="btn btn-secondary" *ngIf="tunnels.activeCount" (click)="tunnels.stopAll()" translate>Stop all</button>
            <button class="btn btn-primary" (click)="modalInstance.dismiss()" translate>Close</button>
        </div>
    `,
})
export class TunnelsModalComponent {
    constructor (
        public modalInstance: NgbActiveModal,
        public tunnels: TunnelsService,
    ) { }

    get count (): number {
        return this.tunnels.list().length
    }

    manage (): void {
        this.modalInstance.close('manage')
    }
}
