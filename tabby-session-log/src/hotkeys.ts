import { Injectable } from '@angular/core'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class SessionLogHotkeyProvider extends HotkeyProvider {
    hotkeys: HotkeyDescription[] = [
        { id: 'session-log-toggle', name: this.translate.instant('Session log: start or stop recording output') },
        { id: 'session-log-record-text', name: this.translate.instant('Session log: record output as plain text') },
        { id: 'session-log-record-cast', name: this.translate.instant('Session log: record output as asciicast') },
        { id: 'session-log-open-current', name: this.translate.instant('Session log: open the current log') },
        { id: 'session-log-reveal-folder', name: this.translate.instant('Session log: open the log folder') },
        { id: 'session-log-save-scrollback', name: this.translate.instant('Session log: save scrollback to a file') },
    ]

    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return this.hotkeys
    }
}
