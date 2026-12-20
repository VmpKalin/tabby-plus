import test from 'node:test'
import assert from 'node:assert/strict'
import { PARKED_STORAGE_VERSION, ParkedRecord, addRecord, applyToken, deserializeParked, formatAge, markActivity, newRecord, patchRecord, removeRecord, serializeParked, summarize, toolbarIconHTML } from '../src/model/parked'

const sshToken = {
    type: 'app:split-tab',
    orientation: 'h',
    ratios: [0.5, 0.5],
    children: [
        { type: 'app:ssh-tab', profile: { type: 'ssh', name: 'db', options: { host: 'db.internal', user: 'ops', port: 22, cwd: '/var/log' } }, savedState: 'scrollback' },
        { type: 'app:local-tab', profile: { type: 'local', name: 'cmd', options: { cwd: 'C:\\work' } } },
    ],
    tabTitle: 'db | cmd',
}

test('parking adds a live record with no activity', () => {
    const list = addRecord([], newRecord('a', 'build', 100))
    assert.equal(list.length, 1)
    assert.deepEqual(list[0], {
        id: 'a', title: 'build', paneCount: 1, parkedAt: 100, hasActivity: false, processDone: false, live: true, token: null,
    })
})

test('parking the same id again replaces the record instead of duplicating it', () => {
    let list = addRecord([], newRecord('a', 'one', 1))
    list = addRecord(list, newRecord('b', 'two', 2))
    list = addRecord(list, newRecord('a', 'one again', 3))
    assert.deepEqual(list.map(x => x.id), ['b', 'a'])
    assert.equal(list[1].title, 'one again')
})

test('unparking or closing removes exactly that record', () => {
    const list = [newRecord('a', 'one', 1), newRecord('b', 'two', 2)]
    assert.deepEqual(removeRecord(list, 'a').map(x => x.id), ['b'])
    assert.deepEqual(removeRecord(list, 'zzz'), list)
    assert.equal(list.length, 2)
})

test('output marks activity with its time; unrelated records are untouched', () => {
    const list = [newRecord('a', 'one', 1), newRecord('b', 'two', 2)]
    const after = markActivity(list, 'b', 500)
    assert.equal(after[1].hasActivity, true)
    assert.equal(after[1].lastActivity, 500)
    assert.equal(after[0], list[0])
    assert.equal(list[1].hasActivity, false)
    assert.equal(markActivity(after, 'b', 900)[1].lastActivity, 900)
    assert.deepEqual(markActivity(list, 'gone', 1), list)
})

test('patchRecord cannot change the id', () => {
    const list = patchRecord([newRecord('a', 'one', 1)], 'a', { id: 'other', title: 'renamed' })
    assert.equal(list[0].id, 'a')
    assert.equal(list[0].title, 'renamed')
})

test('applyToken stores the token and derives host, folder and pane count', () => {
    const list = applyToken([newRecord('a', 'db', 1)], 'a', sshToken)
    assert.equal(list[0].host, 'ops@db.internal')
    assert.equal(list[0].cwd, '/var/log')
    assert.equal(list[0].paneCount, 2)
    assert.equal(list[0].token, sshToken)
    const unchanged = applyToken(list, 'a', null)
    assert.equal(unchanged, list)
})

test('summarize counts tabs that want attention', () => {
    let list: ParkedRecord[] = [newRecord('a', '1', 1), newRecord('b', '2', 1), newRecord('c', '3', 1)]
    assert.deepEqual(summarize(list), { count: 3, attention: 0 })
    list = markActivity(list, 'a', 5)
    list = patchRecord(list, 'c', { processDone: true })
    assert.deepEqual(summarize(list), { count: 3, attention: 2 })
    assert.deepEqual(summarize([]), { count: 0, attention: 0 })
})

test('the parked list survives a restart as not-running entries', () => {
    let list: ParkedRecord[] = [newRecord('a', 'db session', 1000), newRecord('b', 'no token yet', 2000)]
    list = applyToken(list, 'a', sshToken)
    list = markActivity(list, 'a', 1500)

    const restored = deserializeParked(serializeParked(list), 9999)
    // a tab that never produced a token cannot be re-created, so it is not stored
    assert.equal(restored.length, 1)
    assert.equal(restored[0].id, 'a')
    assert.equal(restored[0].title, 'db session')
    assert.equal(restored[0].parkedAt, 1000)
    assert.equal(restored[0].live, false)
    assert.equal(restored[0].hasActivity, false)
    assert.equal(restored[0].host, 'ops@db.internal')
    assert.equal(restored[0].cwd, '/var/log')
    assert.equal(restored[0].paneCount, 2)
    assert.deepEqual(restored[0].token, sshToken)
})

test('deserializeParked returns an empty list for anything it does not understand', () => {
    assert.deepEqual(deserializeParked(undefined, 1), [])
    assert.deepEqual(deserializeParked('', 1), [])
    assert.deepEqual(deserializeParked('{not json', 1), [])
    assert.deepEqual(deserializeParked('[]', 1), [])
    assert.deepEqual(deserializeParked(JSON.stringify({ version: 999, tabs: [{ id: 'a', token: sshToken }] }), 1), [])
    assert.deepEqual(deserializeParked(JSON.stringify({ version: PARKED_STORAGE_VERSION, tabs: 'x' }), 1), [])
})

test('deserializeParked skips bad entries, fills in missing fields and keeps ids unique', () => {
    const restored = deserializeParked(JSON.stringify({
        version: PARKED_STORAGE_VERSION,
        tabs: [
            null,
            { id: 'x', token: null },
            { id: 'x', token: { profile: {} } },
            { token: sshToken },
            { id: 'dup', token: sshToken, title: 'first', parkedAt: 5 },
            { id: 'dup', token: sshToken, title: 'second', parkedAt: 'soon' },
        ],
    }), 4242)
    assert.equal(restored.length, 3)
    assert.equal(restored[0].title, 'db | cmd')
    assert.equal(restored[0].parkedAt, 4242)
    assert.equal(restored[1].parkedAt, 5)
    assert.equal(restored[2].parkedAt, 4242)
    assert.equal(new Set(restored.map(x => x.id)).size, 3)
})

test('formatAge picks a compact unit', () => {
    assert.equal(formatAge(1000, 1000), '0s')
    assert.equal(formatAge(0, 59_999), '59s')
    assert.equal(formatAge(0, 60_000), '1m')
    assert.equal(formatAge(0, 3_599_000), '59m')
    assert.equal(formatAge(0, 3_600_000), '1h')
    assert.equal(formatAge(0, 49 * 3_600_000), '2d')
    // a clock that went backwards must not produce a negative age
    assert.equal(formatAge(5000, 1000), '0s')
})

test('toolbar icon shows the count and highlights when a tab wants attention', () => {
    const empty = toolbarIconHTML({ count: 0, attention: 0 })
    assert.ok(empty.startsWith('<svg'))
    assert.ok(!empty.includes('<span'))

    const quiet = toolbarIconHTML({ count: 3, attention: 0 })
    assert.ok(quiet.includes('>3</span>'))
    assert.ok(!quiet.includes('--bs-warning'))

    const busy = toolbarIconHTML({ count: 120, attention: 1 })
    assert.ok(busy.includes('>99+</span>'))
    assert.ok(busy.includes('--bs-warning'))
    assert.notEqual(quiet, toolbarIconHTML({ count: 3, attention: 1 }))
})

test('the stored parked list holds no credentials or login scripts', () => {
    const token = {
        type: 'app:ssh-tab',
        savedState: 'screen',
        profile: {
            id: 'p',
            type: 'ssh',
            options: { host: 'db.internal', password: 'hunter2', scripts: [{ send: 'hunter2' }], env: { API_TOKEN: 'abc' }, cwd: '/x\nid' },
        },
    }
    const list = applyToken([newRecord('a', 'db', 1000)], 'a', token)
    const stored = serializeParked(list)
    assert.ok(!stored.includes('hunter2'))
    assert.ok(!stored.includes('abc'))
    assert.ok(!stored.includes('scripts'))
    assert.ok(stored.includes('db.internal'))
    assert.ok(stored.includes('screen'))
    // the running tab's own record is untouched
    assert.equal(list[0].token!.profile.options.password, 'hunter2')

    // and a list written by an earlier version is cleaned when it is read
    const old = JSON.stringify({ version: PARKED_STORAGE_VERSION, tabs: [{ id: 'a', title: 'db', parkedAt: 1, token }] })
    const restored = deserializeParked(old, 5)
    assert.equal(restored.length, 1)
    assert.ok(!JSON.stringify(restored).includes('hunter2'))
    assert.ok(!JSON.stringify(restored).includes('abc'))
    assert.equal(restored[0].cwd, undefined)
    assert.equal(restored[0].host, 'db.internal')
    assert.equal(restored[0].token!.savedState, 'screen')
})
