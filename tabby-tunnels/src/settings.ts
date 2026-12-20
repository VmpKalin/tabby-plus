import { Injectable } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { TunnelsSettingsTabComponent } from './components/tunnelsSettingsTab.component'

/** @hidden */
@Injectable()
export class TunnelsSettingsTabProvider extends SettingsTabProvider {
    id = 'tunnels'
    icon = 'exchange-alt'
    title = this.translate.instant('Tunnels')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): any {
        return TunnelsSettingsTabComponent
    }
}
