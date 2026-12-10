import { Injectable } from '@angular/core'
import { ConfigService } from 'tabby-core'

import { SidebarState, showsCollapsed, toggled } from './state'

const COLLAPSED_CLASS = 'sidebar-collapsed'

/** Keeps the collapsed state of the side column in the config and mirrors it onto `<body>` */
@Injectable({ providedIn: 'root' })
export class SidebarService {
    constructor (private config: ConfigService) { }

    start (): void {
        this.config.ready$.toPromise().then(() => {
            this.apply()
            this.config.changed$.subscribe(() => this.apply())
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

    private apply (): void {
        document.body.classList.toggle(COLLAPSED_CLASS, this.collapsed)
        // Terminals size themselves from the window resize event
        window.dispatchEvent(new Event('resize'))
    }
}
