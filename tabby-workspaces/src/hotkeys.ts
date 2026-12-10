import { Injectable } from '@angular/core'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class WorkspacesHotkeyProvider extends HotkeyProvider {
    hotkeys: HotkeyDescription[] = [
        {
            id: 'park-tab',
            name: this.translate.instant('Park tab'),
        },
        {
            id: 'unpark-tab',
            name: this.translate.instant('Unpark the last parked tab'),
        },
        {
            id: 'parked-tabs',
            name: this.translate.instant('Show parked tabs'),
        },
        {
            id: 'save-workspace',
            name: this.translate.instant('Save workspace'),
        },
        {
            id: 'open-workspace',
            name: this.translate.instant('Open workspace'),
        },
    ]

    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return this.hotkeys
    }
}
