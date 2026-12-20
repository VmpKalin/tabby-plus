import { Injectable } from '@angular/core'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class QuickSelectHotkeyProvider extends HotkeyProvider {
    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return [
            {
                id: 'quick-select',
                name: this.translate.instant('Quick select: pick text on screen with the keyboard'),
            },
            {
                id: 'quick-open',
                name: this.translate.instant('Quick open: open a link on screen with the keyboard'),
            },
        ]
    }
}
