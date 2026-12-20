import { Injectable } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { SessionLogSettingsTabComponent } from './components/sessionLogSettingsTab.component'

/** @hidden */
@Injectable()
export class SessionLogSettingsTabProvider extends SettingsTabProvider {
    id = 'session-log'
    icon = 'file-alt'
    title = this.translate.instant('Session log')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): any {
        return SessionLogSettingsTabComponent
    }
}
