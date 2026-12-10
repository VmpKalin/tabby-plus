import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class SwitcherConfigProvider extends ConfigProvider {
    defaults = {
        switcher: {
            /** `{ path, lastUsed, profileId? }`, most recent first */
            recentFolders: [],
            recentFoldersLimit: 30,
            /** Profile id -> epoch milliseconds of the last use */
            recentHosts: {
                __nonStructural: true,
            },
            /** Tags, note and favourite flag of built-in and imported profiles, by profile id */
            profileMeta: {
                __nonStructural: true,
            },
        },
    }

    platformDefaults = {
        [Platform.macOS]: {
            hotkeys: {
                switcher: ['Ctrl-Shift-Space'],
            },
        },
        [Platform.Windows]: {
            hotkeys: {
                switcher: ['Ctrl-Shift-Space'],
            },
        },
        [Platform.Linux]: {
            hotkeys: {
                switcher: ['Ctrl-Shift-Space'],
            },
        },
    }
}
