import { Injectable } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { EnvironmentsSettingsTabComponent } from './components/environmentsSettingsTab.component'

/** @hidden */
@Injectable()
export class EnvironmentsSettingsTabProvider extends SettingsTabProvider {
    id = 'environments'
    icon = 'shield-alt'
    title = this.translate.instant('Environments')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): any {
        return EnvironmentsSettingsTabComponent
    }
}
