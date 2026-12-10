import { Component, HostListener, ViewChild, ViewChildren, QueryList, ElementRef, OnDestroy } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { Observable, Subscription, debounceTime } from 'rxjs'
import { NotificationsService } from 'tabby-core'
import { SwitcherItem } from '../api'
import { rankItems, formatRelativeTime } from '../ranking'
import { ProfileMetaService } from '../services/profileMeta.service'

interface Row {
    item: SwitcherItem
    typeLabel: string
    time: string
}

/** Rendering is what costs time, and nobody scrolls past a screenful or two: they type */
const MAX_ROWS = 60
const PAGE_SIZE = 10

/** @hidden */
@Component({
    selector: 'switcher-modal',
    templateUrl: './switcherModal.component.pug',
    styleUrls: ['./switcherModal.component.scss'],
})
export class SwitcherModalComponent implements OnDestroy {
    filter = ''
    rows: Row[] = []
    selectedIndex = 0
    /** Matches that are not shown because of MAX_ROWS */
    hiddenCount = 0
    @ViewChildren('row') rowElements: QueryList<ElementRef>
    @ViewChild('input') input: ElementRef<HTMLInputElement>

    private items: SwitcherItem[] = []
    private collect: () => SwitcherItem[] = () => []
    private currentId?: string
    private subscription?: Subscription

    constructor (
        private modalInstance: NgbActiveModal,
        private meta: ProfileMetaService,
        private notifications: NotificationsService,
    ) { }

    get itemCount (): number {
        return this.items.length
    }

    /** Called by SwitcherService right after the modal is created */
    setup (collect: () => SwitcherItem[], changed$: Observable<void>, currentId: string|undefined): void {
        this.collect = collect
        this.currentId = currentId
        this.items = collect()
        this.update()
        // Sources announce data that arrived after opening (remote tmux lists, cwd of tabs)
        this.subscription = changed$.pipe(debounceTime(50)).subscribe(() => {
            const selectedId = this.rows[this.selectedIndex]?.item.id
            this.items = this.collect()
            this.update()
            const index = this.rows.findIndex(x => x.item.id === selectedId)
            this.selectedIndex = index === -1 ? Math.min(this.selectedIndex, Math.max(0, this.rows.length - 1)) : index
        })
    }

    ngOnDestroy (): void {
        this.subscription?.unsubscribe()
    }

    @HostListener('keydown', ['$event']) onKeyDown (event: KeyboardEvent): void {
        const modifier = event.ctrlKey || event.metaKey
        const selected = this.selectedRow

        if (event.key === 'Escape') {
            this.close()
        } else if (event.key === 'Enter') {
            event.preventDefault()
            if (selected) {
                this.activate(selected, modifier)
            }
        } else if (event.key === 'ArrowUp') {
            this.select(this.selectedIndex === 0 ? this.rows.length - 1 : this.selectedIndex - 1)
            event.preventDefault()
        } else if (event.key === 'ArrowDown') {
            this.select(this.selectedIndex >= this.rows.length - 1 ? 0 : this.selectedIndex + 1)
            event.preventDefault()
        } else if (event.key === 'PageUp') {
            this.select(this.selectedIndex - PAGE_SIZE)
            event.preventDefault()
        } else if (event.key === 'PageDown') {
            this.select(this.selectedIndex + PAGE_SIZE)
            event.preventDefault()
        } else if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'e') {
            event.preventDefault()
            this.editMeta(selected)
        } else if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd') {
            event.preventDefault()
            this.toggleFavorite(selected)
        }
    }

    onFilterChange (): void {
        this.update()
        this.select(0)
    }

    activate (row: Row, newInstance = false): void {
        const run = newInstance && row.item.activateNew ? row.item.activateNew : row.item.activate
        this.modalInstance.close()
        // After the modal is gone, so that the focus it gives back does not undo ours
        setTimeout(async () => {
            try {
                await run()
            } catch (error) {
                console.error('Switcher: could not activate', row.item.id, error)
                this.notifications.error(error?.message ?? String(error))
            }
        })
    }

    onRowClick (row: Row, event: MouseEvent): void {
        this.activate(row, event.ctrlKey || event.metaKey)
    }

    editMeta (row: Row|undefined, event?: MouseEvent): void {
        event?.stopPropagation()
        if (row?.item.profileId) {
            this.meta.edit(row.item.profileId, row.item.title).finally(() => this.input.nativeElement.focus())
        }
    }

    toggleFavorite (row: Row|undefined, event?: MouseEvent): void {
        event?.stopPropagation()
        if (row?.item.profileId) {
            this.meta.toggleFavorite(row.item.profileId)
        }
        // A click on the star took the focus away from the search box
        this.input.nativeElement.focus()
    }

    isFavorite (row: Row): boolean {
        return row.item.favorite ?? false
    }

    trackRow (_index: number, row: Row): string {
        return row.item.id
    }

    close (): void {
        this.modalInstance.dismiss()
    }

    private get selectedRow (): Row|undefined {
        return this.rows[this.selectedIndex]
    }

    private select (index: number): void {
        this.selectedIndex = Math.max(0, Math.min(this.rows.length - 1, index))
        this.rowElements.get(this.selectedIndex)?.nativeElement.scrollIntoView({ block: 'nearest' })
    }

    private update (): void {
        const now = Date.now()
        const ranked = rankItems(this.items, this.filter, { currentId: this.currentId })
        this.hiddenCount = Math.max(0, ranked.length - MAX_ROWS)
        this.rows = ranked.slice(0, MAX_ROWS).map(({ item }) => ({
            item,
            typeLabel: item.typeLabel ?? item.type,
            time: formatRelativeTime(item.lastActivity, now),
        }))
        this.selectedIndex = Math.max(0, Math.min(this.rows.length - 1, this.selectedIndex))
    }
}
