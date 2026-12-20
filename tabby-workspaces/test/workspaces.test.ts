import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_NAME_LENGTH, SavedWorkspace, countCommands, countPanes, createWorkspace, findByName, normalizeName, overwriteWorkspace, parseWorkspaces, removeWorkspace, renameWorkspace, uniqueName, upsertWorkspace } from '../src/model/workspaces'

const pane = (cwd: string) => ({
    type: 'app:local-tab',
    profile: { id: 'local:cmd', type: 'local', name: 'cmd', options: { cwd, password: 'nope' } },
    savedState: 'x',
})
const splitTab = (...cwds: string[]) => ({
    type: 'app:split-tab',
    orientation: 'h',
    ratios: cwds.map(() => 1 / cwds.length),
    children: cwds.map(pane),
})

function workspace (id: string, name: string): SavedWorkspace {
    return createWorkspace(id, name, [splitTab('C:\\a')], 1000)!
}

test('normalizeName trims, collapses whitespace and limits length', () => {
    assert.equal(normalizeName('  my   work\tspace \n'), 'my work space')
    assert.equal(normalizeName(''), '')
    assert.equal(normalizeName(undefined), '')
    assert.equal(normalizeName(42), '')
    assert.equal(normalizeName('x'.repeat(200)).length, MAX_NAME_LENGTH)
})

test('uniqueName appends a counter, ignoring case', () => {
    assert.equal(uniqueName('Deploy', []), 'Deploy')
    assert.equal(uniqueName('Deploy', ['deploy']), 'Deploy (2)')
    assert.equal(uniqueName('deploy', ['Deploy', 'DEPLOY (2)']), 'deploy (3)')
    const long = uniqueName('y'.repeat(MAX_NAME_LENGTH), ['y'.repeat(MAX_NAME_LENGTH)])
    assert.equal(long.length, MAX_NAME_LENGTH)
    assert.ok(long.endsWith(' (2)'))
})

test('findByName matches case-insensitively after normalising', () => {
    const list = [workspace('1', 'Backend'), workspace('2', 'Logs')]
    assert.equal(findByName(list, '  backend ')?.id, '1')
    assert.equal(findByName(list, 'front'), null)
})

test('createWorkspace sanitises tabs and refuses empty input', () => {
    const created = createWorkspace('id', ' Dev ', [splitTab('C:\\a', 'C:\\b'), null, { type: 'app:split-tab', children: [] }], 5)!
    assert.equal(created.name, 'Dev')
    assert.equal(created.tabs.length, 1)
    assert.equal(created.createdAt, 5)
    assert.equal(created.updatedAt, 5)
    assert.ok(!JSON.stringify(created).includes('nope'))
    assert.ok(!JSON.stringify(created).includes('savedState'))
    assert.equal(countPanes(created), 2)

    assert.equal(createWorkspace('id', '   ', [splitTab('a')], 5), null)
    assert.equal(createWorkspace('id', 'x', [], 5), null)
    assert.equal(createWorkspace('id', 'x', [null, 'junk'], 5), null)
})

test('a workspace survives a round trip through the config file format', () => {
    const original = [workspace('a', 'One'), createWorkspace('b', 'Two', [splitTab('C:\\x', 'C:\\y'), pane('D:\\z')], 2000)!]
    const stored = JSON.parse(JSON.stringify(original))
    assert.deepEqual(parseWorkspaces(stored), original)
})

test('parseWorkspaces tolerates hand-edited and broken config', () => {
    assert.deepEqual(parseWorkspaces(undefined), [])
    assert.deepEqual(parseWorkspaces({ saved: [] }), [])
    assert.deepEqual(parseWorkspaces('[]'), [])

    const parsed = parseWorkspaces([
        null,
        'text',
        { id: 'no-name', tabs: [splitTab('a')] },
        { id: 'no-tabs', name: 'Empty', tabs: [] },
        { id: 'bad-tabs', name: 'Bad', tabs: 'nope' },
        { name: 'No id', tabs: [pane('a')], createdAt: 'yesterday' },
        { id: 'dup', name: 'Same', tabs: [pane('a')], createdAt: 10, updatedAt: 20 },
        { id: 'dup', name: 'same', tabs: [pane('b'), 17] },
    ])
    assert.equal(parsed.length, 3)
    assert.equal(parsed[0].name, 'No id')
    assert.ok(parsed[0].id)
    assert.equal(parsed[0].createdAt, 0)
    assert.equal(parsed[1].updatedAt, 20)
    // ids and names end up unique so that later edits address exactly one entry
    assert.equal(new Set(parsed.map(x => x.id)).size, 3)
    assert.equal(parsed[2].name, 'same (2)')
    assert.equal(parsed[2].tabs.length, 1)
})

test('parseWorkspaces strips secrets that were written into the config by hand', () => {
    const parsed = parseWorkspaces([{ id: '1', name: 'W', tabs: [pane('a')] }])
    assert.ok(!JSON.stringify(parsed).includes('nope'))
})

test('upsertWorkspace replaces in place by id and appends new ones', () => {
    const list = [workspace('1', 'A'), workspace('2', 'B')]
    const replaced = upsertWorkspace(list, { ...workspace('1', 'A2') })
    assert.deepEqual(replaced.map(x => x.name), ['A2', 'B'])
    assert.deepEqual(upsertWorkspace(list, workspace('3', 'C')).map(x => x.id), ['1', '2', '3'])
    assert.deepEqual(list.map(x => x.name), ['A', 'B'])
})

test('renameWorkspace rejects empty, unknown and colliding names', () => {
    const list = [workspace('1', 'A'), workspace('2', 'B')]
    assert.equal(renameWorkspace(list, '1', '  ', 9).error, 'empty')
    assert.equal(renameWorkspace(list, 'x', 'C', 9).error, 'missing')
    assert.equal(renameWorkspace(list, '1', 'b', 9).error, 'taken')
    assert.equal(renameWorkspace(list, '1', 'b', 9).list, list)

    const renamed = renameWorkspace(list, '1', ' New  name ', 9)
    assert.equal(renamed.error, undefined)
    assert.equal(renamed.list[0].name, 'New name')
    assert.equal(renamed.list[0].updatedAt, 9)
    assert.equal(renamed.list[0].createdAt, 1000)
    // changing only the letter case of its own name is allowed
    assert.equal(renameWorkspace(list, '1', 'a', 9).error, undefined)
})

test('overwriteWorkspace swaps the tabs but keeps identity; refuses to empty a workspace', () => {
    const list = [workspace('1', 'A'), workspace('2', 'B')]
    const result = overwriteWorkspace(list, '1', [splitTab('C:\\new', 'C:\\new2'), pane('C:\\third')], 77)
    assert.equal(result[0].id, '1')
    assert.equal(result[0].name, 'A')
    assert.equal(result[0].createdAt, 1000)
    assert.equal(result[0].updatedAt, 77)
    assert.equal(result[0].tabs.length, 2)
    assert.equal(countPanes(result[0]), 3)
    assert.deepEqual(result[1], list[1])
    assert.equal(overwriteWorkspace(list, '1', [null], 77), list)
})

test('removeWorkspace removes only the given id', () => {
    const list = [workspace('1', 'A'), workspace('2', 'B')]
    assert.deepEqual(removeWorkspace(list, '1').map(x => x.id), ['2'])
    assert.deepEqual(removeWorkspace(list, 'x').map(x => x.id), ['1', '2'])
})

test('countCommands counts the commands that will really be typed', () => {
    const workspace: SavedWorkspace = {
        id: 'w',
        name: 'w',
        createdAt: 1,
        updatedAt: 1,
        tabs: [
            { type: 'app:local-tab', profile: { options: {} }, workspaceCommand: 'npm run dev' },
            {
                type: 'app:split-tab',
                orientation: 'h',
                ratios: [0.25, 0.25, 0.25, 0.25],
                children: [
                    { type: 'app:ssh-tab', profile: { options: { host: 'a' } }, workspaceCommand: 'htop' },
                    { type: 'app:ssh-tab', profile: { options: { host: 'a' } } },
                    // attaches to tmux: its command is not typed
                    { type: 'app:ssh-tab', profile: { options: { host: 'a', tmuxSession: 'main' } }, workspaceCommand: 'htop' },
                    // not a terminal
                    { type: 'app:settings', workspaceCommand: 'x' },
                ],
            },
        ],
    }
    assert.equal(countCommands(workspace), 2)
    assert.equal(countCommands({ ...workspace, tabs: [{ type: 'app:local-tab', profile: {} }] }), 0)
})
