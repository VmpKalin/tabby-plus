import { Injectable } from '@angular/core'
import { Command, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'

import { SidebarService } from './sidebar.service'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const ICON = require('./sidebar.svg')

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SidebarCommandProvider extends CommandProvider {
    constructor (
        private sidebar: SidebarService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (): Promise<Command[]> {
        return [{
            id: 'sidebar:toggle',
            label: this.translate.instant('Collapse or expand the terminal list'),
            icon: ICON,
            locations: [CommandLocation.LeftToolbar],
            weight: 1,
            hotkey: 'toggle-sidebar',
            run: async () => this.sidebar.toggle(),
        }]
    }
}
