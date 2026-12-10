import { Injectable } from '@angular/core'
import { TranslateService } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { SnippetsSettingsTabComponent } from './components/snippetsSettingsTab.component'

/** @hidden */
@Injectable()
export class SnippetsSettingsTabProvider extends SettingsTabProvider {
    id = 'snippets'
    icon = 'code'
    title = this.translate.instant('Snippets')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): any {
        return SnippetsSettingsTabComponent
    }
}
