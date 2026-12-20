import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class TunnelsConfigProvider extends ConfigProvider {
    defaults = {
        tunnels: {
            // Saved tunnels (see model/tunnel.ts). No credentials: those belong to the SSH profile.
            items: [],
            reconnect: {
                maxAttempts: 5,
                baseDelaySeconds: 2,
                maxDelaySeconds: 60,
            },
            notifications: true,
        },
        hotkeys: {
            tunnels: [],
            'tunnels-stop-all': [],
        },
    }

    platformDefaults = { }
}
