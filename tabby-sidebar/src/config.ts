import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class SidebarConfigProvider extends ConfigProvider {
    defaults = {
        sidebar: {
            collapsed: false,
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
