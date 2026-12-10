import { Injectable } from '@angular/core'
import { ConfigProvider, HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
export class SftpPlusConfigProvider extends ConfigProvider {
    defaults = {
        sftpPlus: {
            /** Files transferred at the same time */
            concurrency: 2,
            showHidden: false,
            /** SHA-256 comparison after a transfer: 'never', 'resumed' (only resumed transfers) or 'always' */
            checksum: 'resumed',
        },
        hotkeys: {
            'sftp-plus': [],
        },
    }

    platformDefaults = { }
}

/** @hidden */
@Injectable()
export class SftpPlusHotkeyProvider extends HotkeyProvider {
    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return [{
            id: 'sftp-plus',
            name: this.translate.instant('Open the SFTP browser (two panes) for the current SSH tab'),
        }]
    }
}
