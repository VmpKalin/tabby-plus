import { Injectable } from '@angular/core'
import { SettingsTabProvider } from 'tabby-settings'

import { WorkspacesSettingsTabComponent } from './components/workspacesSettingsTab.component'

/** @hidden */
@Injectable()
export class WorkspacesSettingsTabProvider extends SettingsTabProvider {
    id = 'workspaces'
    icon = 'layer-group'
    title = 'Workspaces'

    getComponentType (): any {
        return WorkspacesSettingsTabComponent
    }
}
