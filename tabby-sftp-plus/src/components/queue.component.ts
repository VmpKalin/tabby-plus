import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, NgZone, OnDestroy, Output, ViewChild } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { formatSize } from '../listing'
import { formatDuration } from '../queue/speed'
import { JobState, QueueStats, TransferJob, TransferQueue } from '../queue/transferQueue'
import { FileJob } from '../transfer/engine'
import { visibleRange, VisibleRange } from '../virtualScroll'

/** Must match the row height in queue.component.scss */
const ROW_HEIGHT = 24
const REFRESH_INTERVAL = 250

interface QueueRow {
    job: TransferJob<FileJob>
    icon: string
    percent: number
    sizeText: string
    detail: string
    detailClass: string
    canCancel: boolean
    canRetry: boolean
}

const STATE_LABELS: Record<JobState, string> = {
    queued: 'Queued',
    active: '',
    done: 'Done',
    failed: 'Failed',
    cancelled: 'Cancelled',
    skipped: 'Skipped',
}

/**
 * The transfer list at the bottom of the tab. The queue can hold thousands of jobs (one per
 * file of an uploaded folder), so the list is virtual and repaints on a timer, not per chunk.
 * @hidden
 */
@Component({
    selector: 'sftp-plus-queue',
    templateUrl: './queue.component.pug',
    styleUrls: ['./queue.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SftpPlusQueueComponent implements AfterViewInit, OnDestroy {
    @Input() queue: TransferQueue<FileJob>
    @Input() concurrency = 2
    /** Shown while a folder is being scanned before its files are queued */
    @Input() scanning = ''
    @Output() concurrencyChange = new EventEmitter<number>()
    /** The user asked to stop the folder scan */
    @Output() scanCancelled = new EventEmitter<void>()
    @ViewChild('viewport', { 'static': true }) viewport: ElementRef<HTMLElement>

    collapsed = false
    rows: QueueRow[] = []
    range: VisibleRange = { start: 0, end: 0, offset: 0, totalHeight: 0 }
    stats: QueueStats|null = null
    summary = ''
    totalPercent = 0
    speedText = ''
    etaText = ''

    private timer: any = null
    private resizeObserver: ResizeObserver|null = null
    private onScroll = (): void => this.render()

    private destroyed = false

    constructor (private cdr: ChangeDetectorRef, private zone: NgZone, private translate: TranslateService) { }

    ngAfterViewInit (): void {
        this.zone.runOutsideAngular(() => {
            this.viewport.nativeElement.addEventListener('scroll', this.onScroll, { passive: true })
            this.resizeObserver = new ResizeObserver(() => this.render())
            this.resizeObserver.observe(this.viewport.nativeElement)
            // Progress changes many times a second; polling keeps the cost flat however many jobs run
            this.timer = setInterval(() => {
                if (this.queue.busy || this.stats?.pending) {
                    this.render()
                }
            }, REFRESH_INTERVAL)
        })
        // Not synchronously: this hook runs inside the parent's change detection pass
        Promise.resolve().then(() => this.render())
    }

    ngOnDestroy (): void {
        this.destroyed = true
        clearInterval(this.timer)
        this.resizeObserver?.disconnect()
        this.viewport.nativeElement.removeEventListener('scroll', this.onScroll)
    }

    /** Repaints now; the tab calls this when the queue reports a state change */
    render (): void {
        if (this.destroyed) {
            return
        }
        const jobs = this.queue.jobs
        const stats = this.queue.stats()
        this.stats = stats
        const element = this.viewport.nativeElement
        this.range = visibleRange(element.scrollTop, element.clientHeight, ROW_HEIGHT, jobs.length, 4)
        const rows: QueueRow[] = []
        for (let i = this.range.start; i < this.range.end && i < jobs.length; i++) {
            rows.push(this.describe(jobs[i]))
        }
        this.rows = rows

        const { counts } = stats
        const parts: string[] = []
        const add = (count: number, label: string): void => {
            if (count) {
                parts.push(`${count} ${this.translate.instant(label)}`)
            }
        }
        add(counts.active, 'active')
        add(counts.queued, 'queued')
        add(counts.done, 'done')
        add(counts.failed, 'failed')
        add(counts.cancelled, 'cancelled')
        add(counts.skipped, 'skipped')
        this.summary = parts.join(', ')
        this.totalPercent = stats.totalBytes > 0 ? Math.floor(stats.transferredBytes * 100 / stats.totalBytes) : jobs.length && !stats.pending ? 100 : 0
        this.speedText = stats.pending && stats.speed > 0 ? `${formatSize(Math.round(stats.speed))}/s` : ''
        this.etaText = stats.pending && stats.speed > 0 ? formatDuration(stats.eta) : ''
        this.cdr.detectChanges()
    }

    trackRow (_index: number, row: QueueRow): number {
        return row.job.id
    }

    setConcurrency (value: string): void {
        const parsed = Math.max(1, Math.min(8, parseInt(value) || 1))
        this.concurrencyChange.emit(parsed)
    }

    togglePause (): void {
        if (this.queue.paused) {
            this.queue.resume()
        } else {
            this.queue.pause()
        }
        this.render()
    }

    cancel (job: TransferJob<FileJob>): void {
        this.queue.cancel(job.id)
        this.render()
    }

    retry (job: TransferJob<FileJob>): void {
        this.queue.retry(job.id)
        this.render()
    }

    cancelAll (): void {
        this.queue.cancelAll()
        this.render()
    }

    retryFailed (): void {
        this.queue.retryFailed()
        this.render()
    }

    clearFinished (): void {
        this.queue.clearFinished()
        this.viewport.nativeElement.scrollTop = 0
        this.render()
    }

    private describe (job: TransferJob<FileJob>): QueueRow {
        const percent = job.state === 'done' ? 100 : job.size > 0 ? Math.min(100, Math.floor(job.transferred * 100 / job.size)) : 0
        let detail = STATE_LABELS[job.state] && this.translate.instant(STATE_LABELS[job.state])
        let detailClass = ''
        if (job.state === 'active') {
            detail = job.speed > 0 ? `${formatSize(Math.round(job.speed))}/s` : job.note ?? ''
        } else if (job.state === 'failed') {
            detail = job.error ?? detail
            detailClass = 'text-danger'
        } else if (job.state === 'done') {
            detail = job.note ?? detail
            detailClass = 'text-success'
        } else if (job.note) {
            detail = `${detail}: ${job.note}`
        }
        return {
            job,
            icon: job.payload.direction === 'upload' ? 'fas fa-arrow-up' : 'fas fa-arrow-down',
            percent,
            sizeText: job.state === 'active' ? `${formatSize(job.transferred)} / ${formatSize(job.size)}` : formatSize(job.size),
            detail,
            detailClass,
            canCancel: job.state === 'queued' || job.state === 'active',
            canRetry: job.state === 'failed' || job.state === 'cancelled' || job.state === 'skipped',
        }
    }
}
