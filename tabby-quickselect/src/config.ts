import { ConfigProvider, Platform } from 'tabby-core'
import { DEFAULT_ALPHABET } from './model/labels'
import { BUILTIN_PATTERNS } from './model/patterns'

/** @hidden */
export class QuickSelectConfigProvider extends ConfigProvider {
    defaults = {
        quickselect: {
            patterns: Object.fromEntries(BUILTIN_PATTERNS.map(x => [x.id, x.enabledByDefault])),
            customPatterns: [],
            alphabet: DEFAULT_ALPHABET,
            defaultAction: 'copy',
            dim: true,
            notify: true,
        },
        hotkeys: {
            'quick-select': [],
            'quick-open': [],
        },
    }

    // Ctrl-Shift-Space (WezTerm's key for this) is the switcher here. Of the Ctrl-Shift letters that
    // Tabby and Tabby Plus leave free, G is no readline, tmux or vim chord of its own (a terminal
    // cannot tell it from Ctrl-G, and Tabby takes it before the shell sees it), is not AltGr and is
    // not the input method's Ctrl-Shift-U. "Quick open" has no default: fewer keys taken, and the
    // links can be Ctrl-clicked anyway.
    platformDefaults = {
        [Platform.macOS]: { hotkeys: { 'quick-select': ['⌘-Shift-G'] } },
        [Platform.Windows]: { hotkeys: { 'quick-select': ['Ctrl-Shift-G'] } },
        [Platform.Linux]: { hotkeys: { 'quick-select': ['Ctrl-Shift-G'] } },
    }
}
