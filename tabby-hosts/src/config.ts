import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class HostsConfigProvider extends ConfigProvider {
    defaults = {
        hostFiles: {
            // HostFileSource[]
            sources: [],
        },
        hotkeys: {
            servers: [],
        },
    }

    platformDefaults = {
        [Platform.macOS]: { hotkeys: { servers: ['⌘-Shift-L'] } },
        [Platform.Windows]: { hotkeys: { servers: ['Ctrl-Shift-L'] } },
        [Platform.Linux]: { hotkeys: { servers: ['Ctrl-Shift-L'] } },
    }
}
