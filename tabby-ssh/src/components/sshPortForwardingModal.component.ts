/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, OnInit } from '@angular/core'
import { Subscription, merge, of, switchMap, throttleTime, map, startWith } from 'rxjs'
import { ForwardedPort } from '../session/forwards'
import { SSHSession } from '../session/ssh'
import { ForwardedPortConfig, PortForwardType } from '../api'
import { ForwardTotals, aggregateForwardStats } from '../session/forwardState'

/** How often the counters on screen may change */
const REFRESH_INTERVAL_MS = 500

/** @hidden */
@Component({
    templateUrl: './sshPortForwardingModal.component.pug',
    styleUrls: ['./sshPortForwardingModal.component.scss'],
    // The bindings read live counters; the panel is redrawn only by the throttled subscription below.
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SSHPortForwardingModalComponent implements OnInit, OnDestroy {
    @Input() session: SSHSession
    PortForwardType = PortForwardType
    totals: ForwardTotals = { connections: 0, bytesSent: 0, bytesReceived: 0 }
    private subscription: Subscription|null = null

    constructor (
        private cdr: ChangeDetectorRef,
    ) { }

    ngOnInit (): void {
        // Counters change with every packet. Re-subscribe whenever the list changes and let at
        // most one update through per interval, so a busy tunnel does not redraw the panel constantly.
        this.subscription = this.session.forwardsChanged$.pipe(
            startWith(undefined),
            switchMap(() => merge(of(undefined), ...this.session.forwardedPorts.map(x => x.stats.changed$))),
            throttleTime(REFRESH_INTERVAL_MS, undefined, { leading: true, trailing: true }),
            map(() => aggregateForwardStats(this.session.forwardedPorts.map(x => x.stats))),
        ).subscribe(totals => {
            this.totals = totals
            this.cdr.detectChanges()
        })
    }

    ngOnDestroy (): void {
        this.subscription?.unsubscribe()
    }

    async onForwardAdded (fw: ForwardedPortConfig) {
        const newForward = new ForwardedPort()
        Object.assign(newForward, fw)
        newForward.port = Number(newForward.port)
        newForward.targetPort = Number(newForward.targetPort)
        newForward.adHoc = true
        // A failure is shown on the forward's row, where it can be retried or removed.
        await this.session.addPortForward(newForward).catch(() => null)
    }

    async start (fw: ForwardedPort) {
        await this.session.startPortForward(fw).catch(() => null)
    }

    async stop (fw: ForwardedPort) {
        await this.session.stopPortForward(fw)
    }

    async remove (fw: ForwardedPort) {
        await this.session.removePortForward(fw)
    }

    /** The listening end as it really is: for a remote forward on port 0, the port the server picked. */
    listenPort (fw: ForwardedPort): number {
        return fw.boundPort ?? fw.port
    }

    trackByForward (_index: number, fw: ForwardedPort): ForwardedPort {
        return fw
    }
}
