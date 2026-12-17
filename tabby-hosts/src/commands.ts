import { Injectable } from '@angular/core'
import { AppService, Command, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'

import { ServersTabComponent } from './components/serversTab.component'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const ICON = require('@fortawesome/fontawesome-free/svgs/solid/server.svg')

/** @hidden */
@Injectable({ providedIn: 'root' })
export class HostsCommandProvider extends CommandProvider {
    constructor (
        private app: AppService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (): Promise<Command[]> {
        return [{
            id: 'hosts:servers',
            label: this.translate.instant('Servers from host files'),
            icon: ICON,
            locations: [CommandLocation.LeftToolbar, CommandLocation.StartPage],
            weight: 14,
            hotkey: 'servers',
            run: async () => this.open(),
        }]
    }

    /** Shows the panel, reusing the one that is open */
    open (): void {
        const existing = this.app.tabs.find(tab => tab instanceof ServersTabComponent)
        if (existing) {
            this.app.selectTab(existing)
        } else {
            this.app.openNewTabRaw({ type: ServersTabComponent })
        }
    }
}
