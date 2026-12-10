import { Injectable } from '@angular/core'
import { ConfigProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'

import { SSHReconnectSettingsComponent } from './components/sshReconnectSettings.component'

/** @hidden */
export class SSHReconnectConfigProvider extends ConfigProvider {
    defaults = {
        ssh: {
            reconnect: {
                // Also reconnect profiles left on the default "when session ends" behaviour.
                // Profiles set to "Reconnect" always do.
                auto: false,
                // Seconds
                baseDelay: 1,
                maxDelay: 60,
                stableAfter: 30,
                // 0 = keep trying
                maxAttempts: 0,
            },
        },
    }

    platformDefaults = { }
}

/** @hidden */
@Injectable()
export class SSHReconnectSettingsTabProvider extends SettingsTabProvider {
    id = 'ssh-reconnect'
    icon = 'redo'
    title = 'SSH reconnect'

    getComponentType (): any {
        return SSHReconnectSettingsComponent
    }
}
