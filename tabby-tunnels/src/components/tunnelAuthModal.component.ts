import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { KeyboardInteractivePrompt, SSHProfile } from 'tabby-ssh'

/**
 * Hosts tabby-ssh's own keyboard-interactive panel, which a terminal tab shows inside itself.
 * A tunnel has no tab, so the same panel is shown in a dialog.
 * @hidden
 */
@Component({
    template: `
        <div class="modal-header">
            <h5 class="m-0"><span translate>Tunnel connection</span>: {{title}}</h5>
        </div>
        <keyboard-interactive-auth-panel [profile]="profile" [prompt]="prompt" (done)="modalInstance.close()"></keyboard-interactive-auth-panel>
    `,
})
export class TunnelAuthModalComponent {
    @Input() prompt: KeyboardInteractivePrompt
    @Input() profile: SSHProfile
    @Input() title = ''

    constructor (public modalInstance: NgbActiveModal) { }
}
