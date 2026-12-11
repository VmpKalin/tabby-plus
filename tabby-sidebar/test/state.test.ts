import test from 'node:test'
import assert from 'node:assert/strict'
import { showsCollapsed, toggled, lateDefaults } from '../src/state'

test('toggling an expanded side column collapses it and keeps its side', () => {
    assert.deepEqual(toggled({ tabsLocation: 'right', collapsed: false }), { tabsLocation: 'right', collapsed: true })
})

test('toggling a collapsed side column expands it', () => {
    assert.deepEqual(toggled({ tabsLocation: 'left', collapsed: true }), { tabsLocation: 'left', collapsed: false })
})

test('toggling with a horizontal tab bar moves the tabs to an expanded left column', () => {
    assert.deepEqual(toggled({ tabsLocation: 'top', collapsed: true }), { tabsLocation: 'left', collapsed: false })
    assert.deepEqual(toggled({ tabsLocation: 'bottom', collapsed: false }), { tabsLocation: 'left', collapsed: false })
})

test('a remembered collapsed flag has no effect while the tabs are horizontal', () => {
    assert.equal(showsCollapsed({ tabsLocation: 'top', collapsed: true }), false)
    assert.equal(showsCollapsed({ tabsLocation: 'left', collapsed: true }), true)
    assert.equal(showsCollapsed({ tabsLocation: 'left', collapsed: false }), false)
})

test('late defaults fill only hotkeys that are saved as unbound', () => {
    const current = { a: [], b: ['Ctrl-X'], c: [], d: [] }
    const defaults = { a: ['Ctrl-A'], b: ['Ctrl-B'], c: [], e: ['Ctrl-E'] }
    assert.deepEqual(lateDefaults(current, defaults, ['a', 'b', 'c', 'd', 'e']), { a: ['Ctrl-A'] })
})
