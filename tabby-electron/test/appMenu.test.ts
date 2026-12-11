import test from 'node:test'
import assert from 'node:assert/strict'
import { hotkeyBindings, strokeParts } from '../../tabby-core/src/hotkeyLabel'
import { APP_MENU_LAYOUT, buildAppMenu, MENU_ROLES, RecentHotkeys, toAccelerator } from '../src/appMenu'

const acc = (sequence: string[]) => toAccelerator(sequence.map(strokeParts))
const bindings = (config: unknown) => (id: string) => hotkeyBindings(config, id).map(x => x.map(strokeParts))

test('key bindings become accelerators', () => {
    assert.equal(acc(['⌘-Shift-B']), 'Cmd+Shift+B')
    assert.equal(acc(['Ctrl+⌘+F']), 'Ctrl+Cmd+F')
    assert.equal(acc(['⌘--']), 'Cmd+-')
    assert.equal(acc(['⌘-=']), 'Cmd+=')
    assert.equal(acc(['Ctrl-Shift-Tab']), 'Ctrl+Shift+Tab')
    assert.equal(acc(['⌘-⌥-Enter']), 'Cmd+Alt+Enter')
    assert.equal(acc(['⌘-⌥-[']), 'Cmd+Alt+[')
    assert.equal(acc(['⌘-,']), 'Cmd+,')
})

test('what cannot be an accelerator is left without one', () => {
    assert.equal(acc(['Ctrl-K', 'Ctrl-C']), null)
    assert.equal(acc(['Home']), null)
    assert.equal(acc(['Ctrl-Shift']), null)
    assert.equal(acc(['⌘-Weird']), null)
})

const NAMES = new Map([['new-tab', 'New tab'], ['close-tab', 'Close tab'], ['search', 'Search'], ['clear', 'Clear']])
const CONFIG = { 'new-tab': ['⌘-T'], 'close-tab': ['⌘-W'], search: [['Ctrl-K', 'Ctrl-F'], '⌘-F'], clear: ['⌘-T'] }

test('the menu lists existing actions with their bindings and skips the rest', () => {
    const menus = buildAppMenu([
        { label: 'Shell', items: ['new-tab', 'missing', '-', '-', 'close-tab', '-'] },
        { label: 'Edit', items: [{ role: 'copy' }, { role: 'quit' }, '-', 'search', 'clear'] },
        { label: 'Empty', items: ['missing', '-'] },
    ], NAMES, bindings(CONFIG))
    assert.deepEqual(menus, [
        { label: 'Shell', items: [
            { type: 'hotkey', id: 'new-tab', label: 'New tab', accelerator: 'Cmd+T' },
            { type: 'separator' },
            { type: 'hotkey', id: 'close-tab', label: 'Close tab', accelerator: 'Cmd+W' },
        ] },
        { label: 'Edit', items: [
            { type: 'role', role: 'copy' },
            { type: 'separator' },
            // the chord cannot be shown, the second binding can
            { type: 'hotkey', id: 'search', label: 'Search', accelerator: 'Cmd+F' },
            // Cmd+T is already taken by "New tab"
            { type: 'hotkey', id: 'clear', label: 'Clear' },
        ] },
    ])
})

test('the shipped layout names every action once and only allowed roles', () => {
    const ids = APP_MENU_LAYOUT.flatMap(x => x.items).filter(x => typeof x === 'string' && x !== '-')
    assert.equal(new Set(ids).size, ids.length)
    for (const item of APP_MENU_LAYOUT.flatMap(x => x.items)) {
        if (typeof item !== 'string') {
            assert.ok(MENU_ROLES.includes(item.role), item.role)
        }
    }
})

test('a hotkey seen a moment ago is recognised as the same key press', () => {
    const recent = new RecentHotkeys(400)
    recent.note('new-tab', 1000)
    assert.equal(recent.isRecent('new-tab', 1200), true)
    assert.equal(recent.isRecent('new-tab', 1500), false)
    assert.equal(recent.isRecent('close-tab', 1200), false)
})
