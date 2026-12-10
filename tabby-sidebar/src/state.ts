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
