import { Component, HostBinding, NgZone, OnDestroy, OnInit } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { Subscription } from 'rxjs'
import { ConfigService, NotificationsService, TranslateService } from 'tabby-core'

import { isActive } from '../model/state'
import { ForwardSuggestion, Tunnel } from '../model/tunnel'
import { TunnelsService } from '../services/tunnels.service'
import { EditTunnelModalComponent } from './editTunnelModal.component'

/** @hidden */
@Component({
    templateUrl: './tunnelsSettingsTab.component.pug',
})
export class TunnelsSettingsTabComponent implements OnInit, OnDestroy {
    @HostBinding('class.content-box') true
    suggestions: ForwardSuggestion[] = []
    count = 0
    private subscription: Subscription|null = null

    constructor (
        public config: ConfigService,
        public tunnels: TunnelsService,
        private ngbModal: NgbModal,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private zone: NgZone,
    ) { }

    ngOnInit (): void {
        // Only when the saved list changes: suggestions read every profile, and state changes
        // (which can arrive outside the Angular zone) are the list component's business
        this.subscription = this.tunnels.saved$.subscribe(() => this.zone.run(() => this.refresh()))
        this.refresh()
    }

    ngOnDestroy (): void {
        this.subscription?.unsubscribe()
    }

    refresh (): void {
        this.count = this.tunnels.list().length
        this.tunnels.suggestions().then(suggestions => this.zone.run(() => {
            this.suggestions = suggestions
        }), () => null)
    }

    async newTunnel (): Promise<void> {
        await this.openEditor(this.tunnels.create(), true)
    }

    async edit (tunnel: Tunnel): Promise<void> {
        await this.openEditor({ ...tunnel }, false)
    }

    async saveSuggestion (suggestion: ForwardSuggestion): Promise<void> {
        const tunnel = await this.tunnels.saveSuggestion(suggestion)
        this.notifications.notice(this.translate.instant('Saved as tunnel "{name}"', { name: tunnel.name }))
    }

    trackBySuggestion (index: number): number {
        return index
    }

    private async openEditor (tunnel: Tunnel, isNew: boolean): Promise<void> {
        const modal = this.ngbModal.open(EditTunnelModalComponent)
        const instance = modal.componentInstance as EditTunnelModalComponent
        instance.tunnel = tunnel
        instance.isNew = isNew
        instance.running = isActive(this.tunnels.view(tunnel.id).state)
        const result: Tunnel|null = await modal.result.catch(() => null)
        if (result) {
            await this.tunnels.save(result)
        }
    }
}
