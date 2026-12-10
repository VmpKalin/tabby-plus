import { Inject, Injectable, Optional } from '@angular/core'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'
import { Observable, merge } from 'rxjs'
import { ConfigService, HotkeysService, LogService, Logger } from 'tabby-core'
import { SwitcherItem, SwitcherSourceProvider } from '../api'
import { SwitcherModalComponent } from '../components/switcherModal.component'
import { TabsSwitcherSource } from '../sources/tabs.source'

@Injectable({ providedIn: 'root' })
export class SwitcherService {
    private logger: Logger
    private current: NgbModalRef|null = null

    private constructor (
        private ngbModal: NgbModal,
        private config: ConfigService,
        private hotkeys: HotkeysService,
        private tabsSource: TabsSwitcherSource,
        @Optional() @Inject(SwitcherSourceProvider) private sources: SwitcherSourceProvider[]|null,
        log: LogService,
    ) {
        this.logger = log.create('switcher')
    }

    get active (): boolean {
        return !!this.current
    }

    /** Opens the switcher, or closes it if it is open */
    toggle (): void {
        if (this.current) {
            this.current.dismiss()
            return
        }

        const startedAt = performance.now()
        for (const source of this.enabledSources()) {
            try {
                source.refresh?.()
            } catch (error) {
                this.logger.warn('Source failed to refresh:', error)
            }
        }

        const modal = this.ngbModal.open(SwitcherModalComponent, { size: 'lg' })
        this.current = modal
        // Keys typed into the switcher (Ctrl-D, Ctrl-E, arrows…) are not app hotkeys
        this.hotkeys.disable()
        const closed = () => {
            if (this.current === modal) {
                this.current = null
            }
            this.hotkeys.enable()
        }
        modal.result.then(closed, closed)

        const instance: SwitcherModalComponent = modal.componentInstance
        instance.setup(() => this.collectItems(), this.changed$, this.tabsSource.getCurrentId())
        // Angular renders the rows when the current task ends, which is before this timer fires
        setTimeout(() => {
            this.logger.debug(`Opened in ${(performance.now() - startedAt).toFixed(1)} ms with ${instance.itemCount} items`)
        })
    }

    /** Everything all sources offer right now. Synchronous: sources answer from their caches. */
    collectItems (): SwitcherItem[] {
        const items: SwitcherItem[] = []
        const seen = new Set<string>()
        for (const source of this.enabledSources()) {
            try {
                for (const item of source.getItems()) {
                    if (!seen.has(item.id)) {
                        seen.add(item.id)
                        items.push(item)
                    }
                }
            } catch (error) {
                this.logger.warn('Source failed:', error)
            }
        }
        return items
    }

    /** Fires when some source has new data for an open switcher */
    get changed$ (): Observable<void> {
        return merge(...this.enabledSources().map(x => x.changed$).filter((x): x is Observable<void> => !!x))
    }

    private enabledSources (): SwitcherSourceProvider[] {
        return this.config.enabledServices(this.sources ?? [])
    }
}
