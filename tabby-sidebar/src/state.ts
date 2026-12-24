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

export const MIN_WIDTH = 120
export const MAX_WIDTH = 800

/** The width to use for a saved or dragged value; 0 (also for anything unusable) is the standard width */
export function columnWidth (value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return 0
    }
    return Math.round(Math.min(Math.max(value, MIN_WIDTH), MAX_WIDTH))
}

/** Width after dragging the column's inner edge by `delta` pixels to the right */
export function draggedWidth (start: number, delta: number, location: TabsLocation): number {
    return columnWidth(Math.max(location === 'right' ? start - delta : start + delta, MIN_WIDTH))
}

/** Hotkeys that got a default key combination after configs had already saved them as unbound */
export const LATE_DEFAULT_HOTKEYS = ['import-terminal', 'sftp-plus', 'tmux-sessions']

function sequenceKey (binding: unknown): string|null {
    const strokes = typeof binding === 'string' ? [binding] : binding
    if (!Array.isArray(strokes) || !strokes.length || strokes.some(x => typeof x !== 'string')) {
        return null
    }
    return strokes.map((x: string) => x.toLowerCase()).join(' ')
}

/**
 * Every key combination that is bound in a `hotkeys` config section, mapped to the action that
 * has it. Reads the section the way HotkeysService does: nested groups (`profile: { id: [...] }`),
 * a single string or a list, and a list of strokes for a multi-chord sequence.
 */
export function boundCombinations (hotkeys: Record<string, unknown>, prefix = ''): Map<string, string> {
    const result = new Map<string, string>()
    // eslint-disable-next-line guard-for-in
    for (const key in hotkeys) {
        const value = hotkeys[key]
        const id = prefix + key
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
            for (const [combination, owner] of boundCombinations(value as Record<string, unknown>, `${id}.`)) {
                result.set(combination, owner)
            }
            continue
        }
        for (const binding of typeof value === 'string' ? [value] : Array.isArray(value) ? value : []) {
            const combination = sequenceKey(binding)
            if (combination) {
                result.set(combination, id)
            }
        }
    }
    return result
}

/**
 * Which of `ids` are unbound in the saved config but have a default binding.
 * Returns the bindings to write; a hotkey the user bound to something is never touched, and
 * neither is one whose default key combination already belongs to another action: taking a
 * combination the user relies on (or making it fire two things) is worse than leaving a new
 * action without a key.
 */
export function lateDefaults (current: Record<string, unknown>, defaults: Record<string, unknown>, ids: string[]): Record<string, unknown[]> {
    const result: Record<string, unknown[]> = {}
    const taken = boundCombinations(current)
    for (const id of ids) {
        const now = current[id]
        const fallback = defaults[id]
        if (!Array.isArray(now) || now.length !== 0 || !Array.isArray(fallback) || fallback.length === 0) {
            continue
        }
        const combinations = fallback.map(sequenceKey)
        if (combinations.some(x => x === null || taken.has(x))) {
            continue
        }
        result[id] = [...fallback]
        for (const combination of combinations) {
            taken.set(combination!, id)
        }
    }
    return result
}
