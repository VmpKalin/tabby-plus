import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class ImportConfigProvider extends ConfigProvider {
    defaults = {
        'import': {
            // Print what the other terminal has on screen into the imported tab (macOS Terminal)
            scrollback: true,
            scrollbackLines: 5000,
        },
        hotkeys: {
            'import-terminal': [],
        },
    }

    platformDefaults = {
        [Platform.macOS]: { hotkeys: { 'import-terminal': ['⌘-Shift-O'] } },
        [Platform.Windows]: { hotkeys: { 'import-terminal': ['Ctrl-Shift-O'] } },
        [Platform.Linux]: { hotkeys: { 'import-terminal': ['Ctrl-Shift-O'] } },
    }
}
