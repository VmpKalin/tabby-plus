import { Injectable } from '@angular/core'
import { HotkeyDescription, HotkeyProvider, TranslateService } from 'tabby-core'

/** @hidden */
@Injectable()
export class BlocksHotkeyProvider extends HotkeyProvider {
    hotkeys: HotkeyDescription[] = [
        { id: 'blocks-previous-prompt', name: this.translate.instant('Command blocks: jump to the previous command') },
        { id: 'blocks-next-prompt', name: this.translate.instant('Command blocks: jump to the next command') },
        { id: 'blocks-copy-last-output', name: this.translate.instant('Command blocks: copy the output of the last command') },
        { id: 'blocks-copy-output', name: this.translate.instant('Command blocks: copy the output of the selected command') },
        { id: 'blocks-copy-command', name: this.translate.instant('Command blocks: copy the selected command line') },
        { id: 'blocks-select-block', name: this.translate.instant('Command blocks: select the text of the command block') },
        { id: 'blocks-open-rendered', name: this.translate.instant('Command blocks: open the output of the command rendered') },
        { id: 'blocks-toggle-colours', name: this.translate.instant('Command blocks: colour plain output on or off') },
        { id: 'blocks-notify-when-quiet', name: this.translate.instant('Notify when this tab goes quiet') },
    ]

    constructor (private translate: TranslateService) { super() }

    async provide (): Promise<HotkeyDescription[]> {
        return this.hotkeys
    }
}
