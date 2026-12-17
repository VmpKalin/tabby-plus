/**
 * Tabby Plus: contents of the application menu (the macOS menu bar). Every action is a hotkey ID,
 * so the menu shows the user's current key bindings and runs exactly what the keys run.
 * Pure: the service sends the result to the main process, which owns the menu.
 */

export type MenuLayoutItem = string | { role: string } | '-'

export interface MenuLayout {
    label: string
    items: MenuLayoutItem[]
}

export type AppMenuItem =
    { type: 'separator' }
    | { type: 'role', role: string }
    | { type: 'hotkey', id: string, label: string, accelerator?: string }

export interface AppMenu {
    label: string
    items: AppMenuItem[]
}

/** Roles the main process accepts from the renderer */
export const MENU_ROLES = ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'togglefullscreen', 'toggleDevTools']

export const APP_MENU_LAYOUT: MenuLayout[] = [
    {
        label: 'Shell',
        items: [
            'new-tab', 'new-window', 'profile-selector', 'switcher', 'servers', 'import-terminal', '-',
            'duplicate-tab', 'rename-tab', 'restart-tab', 'reopen-tab', '-',
            'close-pane', 'close-tab',
        ],
    },
    {
        label: 'Edit',
        items: [
            { role: 'undo' }, { role: 'redo' }, '-',
            { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, '-',
            'search', 'clear', 'copy-current-path',
        ],
    },
    {
        label: 'View',
        items: [
            'toggle-sidebar', 'command-selector', '-',
            'zoom-in', 'zoom-out', 'reset-zoom', '-',
            'split-right', 'split-bottom', 'pane-maximize', 'pane-focus-all', '-',
            { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
        ],
    },
    {
        label: 'Tabs',
        items: [
            'next-tab', 'previous-tab', 'move-tab-left', 'move-tab-right', '-',
            'pane-nav-next', 'pane-nav-previous', '-',
            'park-tab', 'parked-tabs', 'explode-tab', 'combine-tabs',
        ],
    },
    {
        label: 'Tools',
        items: [
            'snippets', 'save-workspace', 'open-workspace', '-',
            'sftp-plus', 'tmux-sessions', 'reconnect-tab', 'disconnect-tab', '-',
            'settings-tab.hotkeys',
        ],
    },
]

const ACCELERATOR_NAMES: Record<string, string> = {
    '⌘': 'Cmd', Meta: 'Cmd', '⌥': 'Alt', Alt: 'Alt', Ctrl: 'Ctrl', Shift: 'Shift',
    '=': '=', '-': '-', '+': 'Plus', Space: 'Space', Enter: 'Enter', Tab: 'Tab',
    Backspace: 'Backspace', Delete: 'Delete', Left: 'Left', Right: 'Right', Up: 'Up', Down: 'Down',
    PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Escape: 'Esc',
}
const MODIFIERS = ['Cmd', 'Alt', 'Ctrl', 'Shift']

/**
 * A Tabby key binding as an Electron accelerator ([`⌘`, `Shift`, `B`] → `Cmd+Shift+B`), or null when
 * it cannot be one: a sequence of several strokes, a stroke without a modifier, or an unknown key.
 * @param sequence the strokes of one binding, each split into modifiers and key
 */
export function toAccelerator (sequence: string[][]): string|null {
    if (sequence.length !== 1) {
        return null
    }
    const parts = sequence[0].map(x => (ACCELERATOR_NAMES[x] as string|undefined) ?? (/^([A-Za-z0-9]|F\d{1,2}|[[\],.;'/\\`])$/.test(x) ? x.toUpperCase() : null))
    if (parts.some(x => x === null)) {
        return null
    }
    const key = parts[parts.length - 1]!
    const modifiers = parts.slice(0, -1) as string[]
    if (!modifiers.length || MODIFIERS.includes(key) || modifiers.some(x => !MODIFIERS.includes(x))) {
        return null
    }
    return [...modifiers, key].join('+')
}

/**
 * @param names hotkey ID → its name; actions that do not exist (a disabled plugin) are left out
 * @param bindingsOf hotkey ID → its bindings, each a sequence of strokes split into modifiers and key
 */
export function buildAppMenu (layout: MenuLayout[], names: Map<string, string>, bindingsOf: (id: string) => string[][][], translate: (text: string) => string = x => x): AppMenu[] {
    const used = new Set<string>()
    const menus: AppMenu[] = []
    for (const menu of layout) {
        const items: AppMenuItem[] = []
        for (const item of menu.items) {
            if (item === '-') {
                if (items.length && items[items.length - 1].type !== 'separator') {
                    items.push({ type: 'separator' })
                }
            } else if (typeof item !== 'string') {
                if (MENU_ROLES.includes(item.role)) {
                    items.push({ type: 'role', role: item.role })
                }
            } else if (names.has(item)) {
                const entry: AppMenuItem = { type: 'hotkey', id: item, label: names.get(item)! }
                // The first binding that can be shown; one key combination only once in the whole menu
                for (const sequence of bindingsOf(item)) {
                    const accelerator = toAccelerator(sequence)
                    if (accelerator && !used.has(accelerator)) {
                        used.add(accelerator)
                        entry.accelerator = accelerator
                        break
                    }
                }
                items.push(entry)
            }
        }
        while (items.length && items[items.length - 1].type === 'separator') {
            items.pop()
        }
        if (items.some(x => x.type !== 'separator')) {
            menus.push({ label: translate(menu.label), items })
        }
    }
    return menus
}

/** Suppresses a second run when both the key handler and the menu report the same key press */
export class RecentHotkeys {
    private seen = new Map<string, number>()

    constructor (private windowMs = 400) { }

    note (id: string, now = Date.now()): void {
        this.seen.set(id, now)
    }

    isRecent (id: string, now = Date.now()): boolean {
        const at = this.seen.get(id)
        return at !== undefined && now - at < this.windowMs
    }
}
