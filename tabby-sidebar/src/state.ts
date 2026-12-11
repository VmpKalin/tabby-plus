/** Pure state logic of the side column, kept apart from Angular so it can be unit-tested */

export type TabsLocation = 'top'|'bottom'|'left'|'right'

export interface SidebarState {
    tabsLocation: TabsLocation
    collapsed: boolean
}

export function isSideColumn (location: string): boolean {
    return location === 'left' || location === 'right'
}

/**
 * What the toggle does: with the tabs in a side column it collapses or expands the column;
 * with the tabs in a horizontal bar it moves them into an expanded left column, so the hotkey
 * always ends with the list of terminals on screen or folded away, never with nothing changed.
 */
export function toggled (state: SidebarState): SidebarState {
    if (!isSideColumn(state.tabsLocation)) {
        return { tabsLocation: 'left', collapsed: false }
    }
    return { tabsLocation: state.tabsLocation, collapsed: !state.collapsed }
}

/** The collapsed look only applies while the tabs are in a side column */
export function showsCollapsed (state: SidebarState): boolean {
    return isSideColumn(state.tabsLocation) && state.collapsed
}

/** Hotkeys that got a default key combination after configs had already saved them as unbound */
export const LATE_DEFAULT_HOTKEYS = ['import-terminal', 'sftp-plus', 'tmux-sessions']

/**
 * Which of `ids` are unbound in the saved config but have a default binding.
 * Returns the bindings to write; a hotkey the user bound to something is never touched.
 */
export function lateDefaults (current: Record<string, unknown>, defaults: Record<string, unknown>, ids: string[]): Record<string, unknown[]> {
    const result: Record<string, unknown[]> = {}
    for (const id of ids) {
        const now = current[id]
        const fallback = defaults[id]
        if (Array.isArray(now) && now.length === 0 && Array.isArray(fallback) && fallback.length > 0) {
            result[id] = [...fallback]
        }
    }
    return result
}
