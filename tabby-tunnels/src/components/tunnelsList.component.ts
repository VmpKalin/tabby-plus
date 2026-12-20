import { ChangeDetectorRef, Component, EventEmitter, Input, NgZone, OnDestroy, OnInit, Output } from '@angular/core'
import { Subscription } from 'rxjs'
import { NotificationsService, PlatformService, TranslateService } from 'tabby-core'

import { isActive, phaseBadgeClass, phaseLabel, TunnelPhase } from '../model/state'
import { Tunnel, connectAddress, describeRoute, exposureWarning, findConflicts, typeLabel } from '../model/tunnel'
import { TunnelsService } from '../services/tunnels.service'

interface Row {
    tunnel: Tunnel
    profileName: string
    active: boolean
    phase: TunnelPhase
    label: string
    badge: string
    route: string
    type: string
    address: string
    addressTitle: string
    error: string|null
    notes: string[]
    exposure: string|null
    log: string
}

/**
 * The tunnels with their switches. Used by the quick list and by the settings tab.
 * @hidden
 */
@Component({
    selector: 'tunnels-list',
    templateUrl: './tunnelsList.component.pug',
    styleUrls: ['./tunnelsList.component.scss'],
})
export class TunnelsListComponent implements OnInit, OnDestroy {
    /** Without the edit and delete buttons */
    @Input() compact = false
    @Output() edit = new EventEmitter<Tunnel>()
    rows: Row[] = []
    expanded = new Set<string>()
    private profileNames = new Map<string, string>()
    private subscription: Subscription|null = null
    private ticker: ReturnType<typeof setInterval>|null = null

    constructor (
        private tunnels: TunnelsService,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private zone: NgZone,
        private cdr: ChangeDetectorRef,
        private translate: TranslateService,
    ) { }

    async ngOnInit (): Promise<void> {
        // State changes arrive from native SSH callbacks and timers, not only from clicks
        this.subscription = this.tunnels.changed$.subscribe(() => this.zone.run(() => this.refresh()))
        this.zone.runOutsideAngular(() => {
            // Only the countdown to the next reconnect attempt needs a clock
            this.ticker = setInterval(() => {
                if (this.rows.some(x => x.phase === 'waiting')) {
                    this.zone.run(() => this.refresh())
                }
            }, 1000)
        })
        this.refresh()
        await this.loadProfiles()
    }

    ngOnDestroy (): void {
        this.subscription?.unsubscribe()
        if (this.ticker !== null) {
            clearInterval(this.ticker)
        }
    }

    async loadProfiles (): Promise<void> {
        this.profileNames = new Map((await this.tunnels.sshProfiles()).map(x => [x.id!, x.name]))
        this.refresh()
    }

    refresh (): void {
        const list = this.tunnels.list()
        const conflicts = findConflicts(list)
        const maxAttempts = this.tunnels.reconnectSettings.maxAttempts
        const now = Date.now()
        this.rows = list.map(tunnel => {
            const view = this.tunnels.view(tunnel.id)
            const notes: string[] = []
            if (view.sharedWith.length) {
                notes.push(this.translate.instant('Shares one SSH connection with {names}', { names: view.sharedWith.map(x => `"${x}"`).join(', ') }))
            }
            if (view.reusedConnection) {
                notes.push(this.translate.instant('Uses an SSH connection that was already open'))
            }
            if (view.adopted) {
                notes.push(this.translate.instant('This forward is also set on the profile, which started it with the connection'))
            }
            const others = conflicts.get(tunnel.id)
            if (others && view.state.phase === 'off') {
                notes.push(this.translate.instant('Same listening port as {names}: only one of them can be on', { names: others.map(x => `"${x}"`).join(', ') }))
            }
            const remote = tunnel.type === 'Remote'
            return {
                tunnel,
                profileName: this.profileNames.get(tunnel.profileId) ?? (this.profileNames.size ? this.translate.instant('profile not found') : ''),
                active: isActive(view.state),
                phase: view.state.phase,
                label: phaseLabel(view.state, now, maxAttempts),
                badge: phaseBadgeClass(view.state.phase),
                route: describeRoute(tunnel, view.boundPort),
                type: typeLabel(tunnel.type),
                address: connectAddress(tunnel, view.boundPort),
                addressTitle: this.translate.instant(remote ? 'Copy the address on the server' : 'Copy the local address'),
                error: view.state.error,
                notes,
                exposure: tunnel.allowNonLoopback ? exposureWarning(tunnel) : null,
                log: view.log.join('\n'),
            }
        })
        this.cdr.markForCheck()
    }

    async toggle (row: Row, on: boolean): Promise<void> {
        if (on) {
            this.expanded.delete(row.tunnel.id)
            await this.tunnels.start(row.tunnel.id)
        } else {
            await this.tunnels.stop(row.tunnel.id)
        }
    }

    copy (row: Row): void {
        this.platform.setClipboard({ text: row.address })
        this.notifications.notice(this.translate.instant('Copied {address}', { address: row.address }))
    }

    toggleLog (row: Row): void {
        if (!this.expanded.delete(row.tunnel.id)) {
            this.expanded.add(row.tunnel.id)
        }
    }

    async remove (row: Row): Promise<void> {
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Delete the tunnel "{name}"?', { name: row.tunnel.name }),
            detail: row.active ? this.translate.instant('It is on and will be stopped.') : undefined,
            buttons: [this.translate.instant('Delete'), this.translate.instant('Cancel')],
            defaultId: 1,
            cancelId: 1,
        })
        if (result.response === 0) {
            await this.tunnels.remove(row.tunnel.id)
        }
    }

    trackById (_index: number, row: Row): string {
        return row.tunnel.id
    }
}
