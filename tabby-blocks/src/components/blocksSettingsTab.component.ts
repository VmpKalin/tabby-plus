import { Component, HostBinding } from '@angular/core'
import { BaseComponent, ConfigService, NotificationsService, PlatformService, TranslateService } from 'tabby-core'

import { LABELLED_TYPES, TYPE_COLORS, TYPE_LABELS, TYPE_NAMES } from '../model/classify'
import { SHELLS, ShellId, ShellInfo, wrapSnippet } from '../model/scripts'
import { BlocksService } from '../services/blocks.service'

/* eslint-disable @typescript-eslint/no-var-requires */
const SCRIPTS: Record<ShellId, string> = {
    bash: require('../scripts/tabby-blocks.bash'),
    zsh: require('../scripts/tabby-blocks.zsh'),
    fish: require('../scripts/tabby-blocks.fish'),
    powershell: require('../scripts/tabby-blocks.ps1'),
}
/* eslint-enable @typescript-eslint/no-var-requires */

/** @hidden */
@Component({
    templateUrl: './blocksSettingsTab.component.pug',
    styleUrls: ['./blocksSettingsTab.component.scss'],
})
export class BlocksSettingsTabComponent extends BaseComponent {
    shells = SHELLS
    shell: ShellInfo = SHELLS[process.platform === 'win32' ? 3 : process.platform === 'darwin' ? 1 : 0]
    terminals: { title: string, detected: boolean }[] = []
    types = LABELLED_TYPES
    names = TYPE_NAMES
    labels = TYPE_LABELS
    colors = TYPE_COLORS

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        private blocks: BlocksService,
        private notifications: NotificationsService,
        private platform: PlatformService,
        private translate: TranslateService,
    ) {
        super()
        this.refreshTerminals()
    }

    get snippet (): string {
        return wrapSnippet(SCRIPTS[this.shell.id])
    }

    copySnippet (): void {
        this.platform.setClipboard({ text: this.snippet })
        this.notifications.notice(this.translate.instant('Copied'))
    }

    refreshTerminals (): void {
        this.terminals = this.blocks.listTerminals().map(x => ({ title: x.title, detected: x.detected }))
    }

    save (): void {
        this.config.save()
    }
}
