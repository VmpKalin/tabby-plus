import { Injectable } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { QuickSelectSettingsTabComponent } from './components/quickSelectSettingsTab.component'

/** @hidden */
@Injectable()
export class QuickSelectSettingsTabProvider extends SettingsTabProvider {
    id = 'quickselect'
    icon = 'i-cursor'
    title = this.translate.instant('Quick select')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): any {
        return QuickSelectSettingsTabComponent
    }
}
