import { Component } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { BaseComponent, PlatformService, TranslateService } from 'tabby-core'

import { ParkedRecord, formatAge } from '../model/parked'
import { ParkedTabsService } from '../services/parkedTabs.service'

interface Row {
    record: ParkedRecord
    parkedAge: string
    activityAge: string|null
}

/** @hidden */
@Component({
    templateUrl: './parkedTabsModal.component.pug',
    styleUrls: ['./parkedTabsModal.component.scss'],
})
export class ParkedTabsModalComponent extends BaseComponent {
    rows: Row[] = []
    private timer: any

    constructor (
        private parked: ParkedTabsService,
        private platform: PlatformService,
        private translate: TranslateService,
        private modalInstance: NgbActiveModal,
    ) {
        super()
    }

    ngOnInit (): void {
        this.refresh()
        this.subscribeUntilDestroyed(this.parked.changed$, () => this.refresh())
        // Keeps the "parked 5m ago" column moving while the list stays open
        this.timer = setInterval(() => this.refresh(), 10000)
    }

    ngOnDestroy (): void {
        clearInterval(this.timer)
        super.ngOnDestroy()
    }

    refresh (): void {
        const now = Date.now()
        this.rows = this.parked.records.map(record => ({
            record,
            parkedAge: formatAge(record.parkedAt, now),
            activityAge: record.lastActivity ? formatAge(record.lastActivity, now) : null,
        }))
    }

    trackRow (_index: number, row: Row): string {
        return row.record.id
    }

    async unpark (record: ParkedRecord): Promise<void> {
        this.modalInstance.close()
        await this.parked.unpark(record.id)
    }

    async unparkAll (): Promise<void> {
        this.modalInstance.close()
        await this.parked.unparkAll()
    }

    async close (record: ParkedRecord, event: Event): Promise<void> {
        event.stopPropagation()
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Close "{title}"?', record),
            detail: record.live
                ? this.translate.instant('The tab is parked and still running. Closing it ends its session.')
                : undefined,
            buttons: [
                this.translate.instant('Close'),
                this.translate.instant('Keep'),
            ],
            defaultId: 1,
            cancelId: 1,
        })
        if (result.response === 0) {
            await this.parked.close(record.id)
        }
    }

    dismiss (): void {
        this.modalInstance.dismiss()
    }
}
