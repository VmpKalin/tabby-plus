import test from 'node:test'
import assert from 'node:assert/strict'
import { formatStroke, hotkeyBindings, labelWithHotkey, strokeParts } from '../src/hotkeyLabel'

const CONFIG = {
    'toggle-sidebar': ['⌘-Shift-B'],
    'zoom-out': ['⌘--', '⌘-Shift--'],
    chord: [['Ctrl-K', 'Ctrl-C']],
    'import-terminal': [],
    'settings-tab': { ssh: ['Ctrl-Alt-S'] },
    broken: 'nope',
}

test('bindings are read as sequences, flat or nested', () => {
    assert.deepEqual(hotkeyBindings(CONFIG, 'toggle-sidebar'), [['⌘-Shift-B']])
    assert.deepEqual(hotkeyBindings(CONFIG, 'chord'), [['Ctrl-K', 'Ctrl-C']])
    assert.deepEqual(hotkeyBindings(CONFIG, 'settings-tab.ssh'), [['Ctrl-Alt-S']])
    assert.deepEqual(hotkeyBindings(CONFIG, 'import-terminal'), [])
    assert.deepEqual(hotkeyBindings(CONFIG, 'missing'), [])
    assert.deepEqual(hotkeyBindings(CONFIG, 'broken'), [])
    assert.deepEqual(hotkeyBindings(undefined, 'x'), [])
})

test('a stroke is split into modifiers and key, also when the key is a dash or the separator a plus', () => {
    assert.deepEqual(strokeParts('⌘-Shift-B'), ['⌘', 'Shift', 'B'])
    assert.deepEqual(strokeParts('⌘--'), ['⌘', '-'])
    assert.deepEqual(strokeParts('⌘-Shift--'), ['⌘', 'Shift', '-'])
    assert.deepEqual(strokeParts('Ctrl+⌘+F'), ['Ctrl', '⌘', 'F'])
    assert.deepEqual(strokeParts('⌘-='), ['⌘', '='])
    assert.deepEqual(strokeParts('Home'), ['Home'])
})

test('strokes are shown the way the platform writes them', () => {
    assert.equal(formatStroke('⌘-Shift-B', true), '⌘⇧B')
    assert.equal(formatStroke('Ctrl-Shift-Tab', true), '⌃⇧⇥')
    assert.equal(formatStroke('Ctrl-Shift-B', false), 'Ctrl+Shift+B')
})

test('a label gets its first binding; without one it stays as it is', () => {
    assert.equal(labelWithHotkey('Snippets…', [['⌘-Shift-S']], true), 'Snippets… (⌘⇧S)')
    assert.equal(labelWithHotkey('Copy', [['Ctrl-K', 'Ctrl-C']], false), 'Copy (Ctrl+K Ctrl+C)')
    assert.equal(labelWithHotkey('Import', [], true), 'Import')
})
