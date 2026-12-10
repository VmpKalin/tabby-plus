import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class WorkspacesConfigProvider extends ConfigProvider {
    defaults = {
        workspaces: {
            saved: [],
            restoreParkedEagerly: false,
            notifyOnParkedProcessExit: false,
        },
        hotkeys: {
            'park-tab': [],
            'unpark-tab': [],
            'parked-tabs': [],
            'save-workspace': [],
            'open-workspace': [],
        },
    }

    platformDefaults = {
        [Platform.macOS]: {
            hotkeys: {
                'park-tab': ['⌘-Shift-H'],
                'parked-tabs': ['⌘-Shift-J'],
            },
        },
        [Platform.Windows]: {
            hotkeys: {
                'park-tab': ['Ctrl-Shift-H'],
                'parked-tabs': ['Ctrl-Shift-J'],
            },
        },
        [Platform.Linux]: {
            hotkeys: {
                'park-tab': ['Ctrl-Shift-H'],
                'parked-tabs': ['Ctrl-Shift-J'],
            },
        },
    }
}
