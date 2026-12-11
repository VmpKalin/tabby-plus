import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class TmuxConfigProvider extends ConfigProvider {
    defaults = {
        hotkeys: {
            'tmux-sessions': [],
        },
    }

    platformDefaults = {
        [Platform.macOS]: { hotkeys: { 'tmux-sessions': ['⌘-Shift-M'] } },
        [Platform.Windows]: { hotkeys: { 'tmux-sessions': ['Ctrl-Shift-M'] } },
        [Platform.Linux]: { hotkeys: { 'tmux-sessions': ['Ctrl-Shift-M'] } },
    }
}
