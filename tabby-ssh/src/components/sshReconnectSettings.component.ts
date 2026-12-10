import { Component, HostBinding } from '@angular/core'
import { ConfigService } from 'tabby-core'

/** @hidden */
@Component({
    selector: 'ssh-reconnect-settings',
    templateUrl: './sshReconnectSettings.component.pug',
})
export class SSHReconnectSettingsComponent {
    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
    ) { }

    /** Number inputs hand back null while empty; never store that. */
    setNumber (key: 'baseDelay'|'maxDelay'|'stableAfter'|'maxAttempts', value: unknown, min: number): void {
        const n = typeof value === 'number' ? value : parseFloat(String(value))
        if (!Number.isFinite(n) || n < min) {
            return
        }
        this.config.store.ssh.reconnect[key] = key === 'maxAttempts' ? Math.floor(n) : n
        this.config.save()
    }
}
