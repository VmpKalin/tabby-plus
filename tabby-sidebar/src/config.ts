import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class SidebarConfigProvider extends ConfigProvider {
    defaults = {
        sidebar: {
            collapsed: false,
            /** Width of the expanded column in pixels; 0 is the standard width */
            width: 0,
            /** Version of the one-time hotkey default migration that has run on this config */
            hotkeyDefaults: 0,
        },
        hotkeys: {
            'toggle-sidebar': [],
        },
    }

    platformDefaults = {
        [Platform.macOS]: { hotkeys: { 'toggle-sidebar': ['⌘-Shift-B'] } },
        [Platform.Windows]: { hotkeys: { 'toggle-sidebar': ['Ctrl-Shift-B'] } },
        [Platform.Linux]: { hotkeys: { 'toggle-sidebar': ['Ctrl-Shift-B'] } },
    }
}
