import { Injectable } from '@angular/core'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class TriggersHotkeyProvider extends HotkeyProvider {
    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return [
            {
                id: 'triggers-toggle',
                name: this.translate.instant('Turn triggers on or off in this terminal'),
            },
            {
                id: 'triggers-clear-highlights',
                name: this.translate.instant('Clear trigger highlights in this terminal'),
            },
            {
                id: 'triggers-settings',
                name: this.translate.instant('Open trigger settings'),
            },
        ]
    }
}
