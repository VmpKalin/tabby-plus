import { Injectable } from '@angular/core'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class TunnelsHotkeyProvider extends HotkeyProvider {
    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return [
            { id: 'tunnels', name: this.translate.instant('Show tunnels') },
            { id: 'tunnels-stop-all', name: this.translate.instant('Stop all tunnels') },
        ]
    }
}
