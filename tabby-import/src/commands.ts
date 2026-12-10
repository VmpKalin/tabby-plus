import { Injectable } from '@angular/core'
import { Command, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'

import { ExternalTerminalsService } from './services/externalTerminals.service'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const ICON = require('./import.svg')

/** @hidden */
@Injectable({ providedIn: 'root' })
export class ImportCommandProvider extends CommandProvider {
    constructor (
        private external: ExternalTerminalsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (): Promise<Command[]> {
        return [{
            id: 'import:external-terminal',
            label: this.translate.instant('Import a terminal from another application…'),
            icon: ICON,
            locations: [CommandLocation.LeftToolbar, CommandLocation.StartPage],
            weight: 15,
            hotkey: 'import-terminal',
            // Commands run one after another, so the picker is not waited for
            run: async () => {
                this.external.showSelector().catch(error => console.error('Import command failed:', error))
            },
        }]
    }
}
