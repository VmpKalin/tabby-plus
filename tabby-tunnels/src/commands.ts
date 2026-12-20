import { Injectable } from '@angular/core'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'
import { AppService, Command, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'

import { TunnelsModalComponent } from './components/tunnelsModal.component'
import { TunnelsService } from './services/tunnels.service'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const ICON = require('@fortawesome/fontawesome-free/svgs/solid/right-left.svg')

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TunnelsCommandProvider extends CommandProvider {
    private modal: NgbModalRef|null = null

    constructor (
        private app: AppService,
        private ngbModal: NgbModal,
        private tunnels: TunnelsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (): Promise<Command[]> {
        return [
            {
                id: 'tunnels:show',
                group: 'tunnels',
                label: this.translate.instant('Tunnels…'),
                icon: ICON,
                weight: 16,
                locations: [CommandLocation.LeftToolbar, CommandLocation.StartPage],
                hotkey: 'tunnels',
                // Not awaited: CommandService runs commands one after another, and this one
                // lasts for as long as the list stays open
                run: async () => {
                    this.showList().catch(error => console.error('Tunnels:', error))
                },
            },
            {
                id: 'tunnels:stop-all',
                group: 'tunnels',
                label: this.translate.instant('Stop all tunnels'),
                locations: [],
                hotkey: 'tunnels-stop-all',
                run: async () => this.tunnels.stopAll(),
            },
            {
                id: 'tunnels:settings',
                group: 'tunnels',
                label: this.translate.instant('Manage tunnels'),
                locations: [],
                run: async () => this.openSettings(),
            },
        ]
    }

    async showList (): Promise<void> {
        if (this.modal) {
            return
        }
        this.modal = this.ngbModal.open(TunnelsModalComponent, { size: 'lg' })
        const result = await this.modal.result.catch(() => null)
        this.modal = null
        if (result === 'manage') {
            this.openSettings()
        }
    }

    openSettings (): void {
        const existing = this.app.tabs.find(tab => tab instanceof SettingsTabComponent) as SettingsTabComponent|undefined
        if (existing) {
            existing.activeTab = 'tunnels'
            this.app.selectTab(existing)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'tunnels' } })
        }
    }
}
