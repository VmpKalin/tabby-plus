import { Injectable } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { TriggersSettingsTabComponent } from './components/triggersSettingsTab.component'

/** @hidden */
@Injectable()
export class TriggersSettingsTabProvider extends SettingsTabProvider {
    id = 'triggers'
    icon = 'bolt'
    title = this.translate.instant('Triggers')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): any {
        return TriggersSettingsTabComponent
    }
}
