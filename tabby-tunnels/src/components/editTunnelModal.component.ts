import { Component, Input, OnInit } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import { classifyBindAddress } from '../model/address'
import { TUNNEL_TYPES, Tunnel, TunnelIssue, TunnelType, describeRoute, openSSHOption, typeLabel, validateTunnel } from '../model/tunnel'
import { TunnelsService } from '../services/tunnels.service'

interface ProfileChoice {
    id: string
    name: string
}

/** @hidden */
@Component({
    templateUrl: './editTunnelModal.component.pug',
})
export class EditTunnelModalComponent implements OnInit {
    /** Edited in place on a copy made by the caller */
    @Input() tunnel: Tunnel
    @Input() isNew = false
    /** The tunnel is on: saving stops it */
    @Input() running = false
    types = TUNNEL_TYPES.map(type => ({ type, label: typeLabel(type) }))
    profiles: ProfileChoice[] = []
    issues: TunnelIssue[] = []
    touched = false

    constructor (
        private modalInstance: NgbActiveModal,
        private tunnels: TunnelsService,
    ) { }

    async ngOnInit (): Promise<void> {
        this.validate()
        this.profiles = (await this.tunnels.sshProfiles()).map(x => ({ id: x.id!, name: x.name }))
        // A profile deleted since stays listed, so that it can be seen and replaced
        if (this.tunnel.profileId && !this.profiles.some(x => x.id === this.tunnel.profileId)) {
            this.profiles.push({ id: this.tunnel.profileId, name: `${this.tunnel.profileId} (not found)` })
        }
    }

    get exposed (): boolean {
        const kind = classifyBindAddress(this.tunnel.bindAddress)
        return kind === 'any' || kind === 'other'
    }

    get errors (): TunnelIssue[] {
        return this.issues.filter(x => x.level === 'error')
    }

    get warnings (): TunnelIssue[] {
        return this.issues.filter(x => x.level === 'warning')
    }

    get summary (): string {
        return this.errors.length ? '' : `${describeRoute(this.tunnel)}   (ssh ${openSSHOption(this.tunnel)})`
    }

    get listenLabel (): string {
        return this.tunnel.type === 'Remote' ? 'Listen on the server' : 'Listen on this computer'
    }

    get targetLabel (): string {
        return this.tunnel.type === 'Remote' ? 'Forward to (reached from this computer)' : 'Forward to (reached from the server)'
    }

    setType (type: TunnelType): void {
        this.tunnel.type = type
        this.validate()
    }

    validate (): void {
        if (!this.exposed) {
            // The confirmation belongs to one address; it must not carry over to the next one typed
            this.tunnel.allowNonLoopback = false
        }
        this.issues = validateTunnel({
            ...this.tunnel,
            listenPort: this.toPort(this.tunnel.listenPort),
            targetPort: this.toPort(this.tunnel.targetPort),
        })
    }

    save (): void {
        this.touched = true
        this.validate()
        if (this.errors.length) {
            return
        }
        this.tunnel.listenPort = this.toPort(this.tunnel.listenPort)
        this.tunnel.targetPort = this.toPort(this.tunnel.targetPort)
        this.modalInstance.close(this.tunnel)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }

    /** Number inputs hand over null or a string while they are being edited */
    private toPort (value: unknown): number {
        if (value === null || value === undefined || value === '') {
            return NaN
        }
        return Number(value)
    }
}
