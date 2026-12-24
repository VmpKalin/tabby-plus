import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_WIDTH, MIN_WIDTH, boundCombinations, columnWidth, draggedWidth, showsCollapsed, toggled, lateDefaults } from '../src/state'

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

test('a late default is skipped when its key combination already belongs to another action', () => {
    const defaults = { a: ['Ctrl-Shift-M'], b: ['Ctrl-Shift-I'], c: ['Ctrl-Shift-U'] }
    // bound by the user to something else, in another letter case
    assert.deepEqual(lateDefaults({ a: [], b: [], c: [], other: ['ctrl-shift-m'] }, defaults, ['a', 'b', 'c']), { b: ['Ctrl-Shift-I'], c: ['Ctrl-Shift-U'] })
    // as a single string, as an explicit one-stroke sequence, and inside a group
    assert.deepEqual(lateDefaults({ a: [], b: [], c: [], other: 'Ctrl-Shift-M' }, defaults, ['a']), {})
    assert.deepEqual(lateDefaults({ a: [], b: [], c: [], other: [['Ctrl-Shift-I']] }, defaults, ['a', 'b']), { a: ['Ctrl-Shift-M'] })
    assert.deepEqual(lateDefaults({ a: [], b: [], c: [], profile: { 'ssh:x': ['Ctrl-Shift-U'] } }, defaults, ['c']), {})
    // a two-stroke sequence that merely starts with the same keys is a different combination
    assert.deepEqual(lateDefaults({ a: [], other: [['Ctrl-Shift-M', 'X']] }, defaults, ['a']), { a: ['Ctrl-Shift-M'] })
})

test('two late defaults with the same combination do not both get it', () => {
    assert.deepEqual(lateDefaults({ a: [], b: [] }, { a: ['Ctrl-K'], b: ['Ctrl-K'] }, ['a', 'b']), { a: ['Ctrl-K'] })
})

test('boundCombinations lists what is bound and to which action', () => {
    const bound = boundCombinations({ a: ['Ctrl-A', ['Ctrl-K', 'Ctrl-A']], b: [], c: 'Alt-C', group: { d: ['Ctrl-D'] }, junk: 5 })
    assert.deepEqual([...bound], [['ctrl-a', 'a'], ['ctrl-k ctrl-a', 'a'], ['alt-c', 'c'], ['ctrl-d', 'group.d']])
})

test('columnWidth keeps a usable width and treats the rest as the standard one', () => {
    assert.equal(columnWidth(260.4), 260)
    assert.equal(columnWidth(5), MIN_WIDTH)
    assert.equal(columnWidth(5000), MAX_WIDTH)
    for (const value of [0, -10, NaN, Infinity, null, undefined, '300']) {
        assert.equal(columnWidth(value), 0)
    }
})

test('dragging the edge widens a left column to the right and a right column to the left', () => {
    assert.equal(draggedWidth(200, 50, 'left'), 250)
    assert.equal(draggedWidth(200, 50, 'right'), 150)
    assert.equal(draggedWidth(200, -50, 'right'), 250)
    // far past the window edge it stops at the minimum instead of jumping to the standard width
    assert.equal(draggedWidth(200, -900, 'left'), MIN_WIDTH)
})
