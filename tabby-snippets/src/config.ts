import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class SnippetsConfigProvider extends ConfigProvider {
    defaults = {
        snippets: {
            items: [],
            groups: [],
            defaultAction: 'insert',
            sendToAllPanes: false,
            scopeMode: 'filter',
            rememberValues: true,
        },
        hotkeys: {
            snippets: [],
        },
    }

    // Ctrl-Shift-S is split-right on Windows and Linux, and Ctrl-Alt-<letter> is AltGr there,
    // which types a character on many keyboard layouts
    platformDefaults = {
        [Platform.macOS]: {
            hotkeys: {
                snippets: ['⌘-Shift-S'],
            },
        },
        [Platform.Windows]: {
            hotkeys: {
                snippets: ['Ctrl-Shift-X'],
            },
        },
        [Platform.Linux]: {
            hotkeys: {
                snippets: ['Ctrl-Shift-X'],
            },
        },
    }
}
