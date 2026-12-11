/**
 * Tabby Plus: shows which keys run an action, for tooltips and the application menu.
 * Pure helpers over the `hotkeys` section of the config.
 */

/** All key sequences bound to a hotkey ID; IDs with dots (`settings-tab.ssh`) are nested in the config */
export function hotkeyBindings (hotkeysConfig: unknown, id: string): string[][] {
    let node: any = (hotkeysConfig as any)?.[id]
    if (node === undefined) {
        node = hotkeysConfig
        for (const part of id.split('.')) {
            node = node?.[part]
        }
    }
    if (!Array.isArray(node)) {
        return []
    }
    return node
        .map(sequence => typeof sequence === 'string' ? [sequence] : sequence)
        .filter(sequence => Array.isArray(sequence) && sequence.length > 0 && sequence.every(x => typeof x === 'string' && !!x))
}

/** `⌘-Shift-B` → [`⌘`, `Shift`, `B`]; the key itself may be `-` (`⌘--`) or the separator may be `+` */
export function strokeParts (stroke: string): string[] {
    const parts: string[] = []
    let rest = stroke
    while (rest.length > 1) {
        const index = rest.slice(0, -1).search(/[-+]/)
        if (index <= 0) {
            break
        }
        parts.push(rest.slice(0, index))
        rest = rest.slice(index + 1)
    }
    parts.push(rest)
    return parts
}

const MAC_SYMBOLS: Record<string, string> = {
    Ctrl: '⌃', Shift: '⇧', Alt: '⌥', '⌥': '⌥', '⌘': '⌘', Meta: '⌘',
    Left: '←', Right: '→', Up: '↑', Down: '↓', Enter: '↩', Backspace: '⌫', Delete: '⌦', Tab: '⇥', Space: '␣',
}

/** `⌘-Shift-B` → `⌘⇧B` on macOS, `Ctrl-Shift-B` → `Ctrl+Shift+B` elsewhere */
export function formatStroke (stroke: string, mac: boolean): string {
    const parts = strokeParts(stroke)
    return mac ? parts.map(x => MAC_SYMBOLS[x] ?? x).join('') : parts.join('+')
}

/** `Snippets… (⌘⇧S)`; only the first binding is shown, a multi-key sequence with spaces between its keys */
export function labelWithHotkey (label: string, bindings: string[][], mac: boolean): string {
    if (!bindings.length) {
        return label
    }
    return `${label} (${bindings[0].map(x => formatStroke(x, mac)).join(' ')})`
}
