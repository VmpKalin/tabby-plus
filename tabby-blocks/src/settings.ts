import { Injectable } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { BlocksSettingsTabComponent } from './components/blocksSettingsTab.component'

/** @hidden */
@Injectable()
export class BlocksSettingsTabProvider extends SettingsTabProvider {
    id = 'blocks'
    icon = 'layer-group'
    title = this.translate.instant('Command blocks')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): any {
        return BlocksSettingsTabComponent
    }
}
