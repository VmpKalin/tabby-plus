import { Injectable } from '@angular/core'
import { AppService, ConfigService } from 'tabby-core'

import { ColumnResizer } from './resizer'
import { LATE_DEFAULT_HOTKEYS, SidebarState, columnWidth, draggedWidth, lateDefaults, showsCollapsed, toggled } from './state'

const COLLAPSED_CLASS = 'sidebar-collapsed'
const RESIZED_CLASS = 'sidebar-resized'

/** Keeps the collapsed state and the width of the side column in the config and mirrors it onto `<body>` */
@Injectable({ providedIn: 'root' })
export class SidebarService {
    private resizer = new ColumnResizer({
        widthAfter: (start, delta) => draggedWidth(start, delta, this.state.tabsLocation),
        preview: width => this.showWidth(width),
        commit: width => {
            this.setWidth(width).catch(error => console.error('Column width:', error))
        },
    })

    constructor (
        private config: ConfigService,
        private app: AppService,
    ) { }

    start (): void {
        this.config.ready$.toPromise().then(() => {
            this.apply()
            this.config.changed$.subscribe(() => this.apply())
            // The column is rendered in the change detection that follows this event
            this.app.ready$.subscribe(() => setTimeout(() => this.resizer.attach()))
            this.applyLateHotkeyDefaults().catch(error => console.error('Hotkey defaults:', error))
        })
    }

    get state (): SidebarState {
        return {
            tabsLocation: this.config.store.appearance.tabsLocation,
            collapsed: !!this.config.store.sidebar.collapsed,
        }
    }

    get collapsed (): boolean {
        return showsCollapsed(this.state)
    }

    async toggle (): Promise<void> {
        const next = toggled(this.state)
        this.config.store.appearance.tabsLocation = next.tabsLocation
        this.config.store.sidebar.collapsed = next.collapsed
        this.apply()
        await this.config.save()
    }

    /** Remembers the width of the expanded column; 0 goes back to the standard one */
    async setWidth (width: number): Promise<void> {
        this.config.store.sidebar.width = columnWidth(width)
        this.apply()
        await this.config.save()
    }

    /**
     * The config file keeps every hotkey once saved, so a default added later never reaches it.
     * Done once per config (`sidebar.hotkeyDefaults`): afterwards an emptied binding stays empty.
     */
    private async applyLateHotkeyDefaults (): Promise<void> {
        if (this.config.store.sidebar.hotkeyDefaults >= 1) {
            return
        }
        const bindings = lateDefaults(this.config.store.hotkeys, this.config.getDefaults().hotkeys ?? {}, LATE_DEFAULT_HOTKEYS)
        for (const [id, value] of Object.entries(bindings)) {
            this.config.store.hotkeys[id] = value
        }
        this.config.store.sidebar.hotkeyDefaults = 1
        await this.config.save()
    }

    private apply (): void {
        document.body.classList.toggle(COLLAPSED_CLASS, this.collapsed)
        if (!this.resizer.dragging) {
            this.showWidth(columnWidth(this.config.store.sidebar.width))
        }
        // Terminals size themselves from the window resize event
        window.dispatchEvent(new Event('resize'))
    }

    private showWidth (width: number): void {
        document.body.classList.toggle(RESIZED_CLASS, width > 0)
        document.body.style.setProperty('--sidebar-width', `${width}px`)
    }
}
