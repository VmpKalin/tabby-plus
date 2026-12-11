import { Injectable, NgZone } from '@angular/core'
import { debounceTime } from 'rxjs'
import { ConfigService, HostAppService, HotkeysService, Platform, TranslateService, hotkeyBindings, strokeParts } from 'tabby-core'

import { APP_MENU_LAYOUT, buildAppMenu, RecentHotkeys } from '../appMenu'
import { ElectronService } from './electron.service'

/**
 * Tabby Plus: fills the macOS menu bar with the application's actions and their current key
 * bindings. The menu belongs to the main process; this side says what is in it and runs the
 * action when an item is chosen.
 */
@Injectable({ providedIn: 'root' })
export class AppMenuService {
    private recent = new RecentHotkeys()

    constructor (
        private config: ConfigService,
        private hotkeys: HotkeysService,
        private hostApp: HostAppService,
        private electron: ElectronService,
        private translate: TranslateService,
        private zone: NgZone,
    ) { }

    start (): void {
        if (this.hostApp.platform !== Platform.macOS) {
            return
        }
        this.hotkeys.unfilteredHotkey$.subscribe(id => this.recent.note(id))
        this.electron.ipcRenderer.on('host:menu-hotkey', (_event, id: string) => this.zone.run(() => {
            // A key combination shown in the menu can reach both the key handler and the menu
            if (typeof id === 'string' && !this.recent.isRecent(id)) {
                this.hotkeys.trigger(id)
            }
        }))
        this.config.changed$.pipe(debounceTime(300)).subscribe(() => this.update())
        this.update()
    }

    private async update (): Promise<void> {
        try {
            const names = new Map((await this.hotkeys.getHotkeyDescriptions()).map(x => [x.id, x.name]))
            const bindingsOf = (id: string) => hotkeyBindings(this.config.store.hotkeys, id).map(sequence => sequence.map(strokeParts))
            const menu = buildAppMenu(APP_MENU_LAYOUT, names, bindingsOf, x => this.translate.instant(x))
            this.electron.ipcRenderer.send('app:set-menu', menu)
        } catch (error) {
            console.error('Could not build the application menu:', error)
        }
    }
}
