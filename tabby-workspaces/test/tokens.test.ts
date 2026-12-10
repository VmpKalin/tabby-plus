import test from 'node:test'
import assert from 'node:assert/strict'
import { COMMAND_KEY, TokenLike, collectLeaves, describeLeaf, describeToken, resolveProfiles, sanitizeToken, setPaneCommand, stripSecrets } from '../src/model/tokens'

function localPane (cwd: string, extra: Record<string, any> = {}): TokenLike {
    return {
        type: 'app:local-tab',
        profile: {
            id: 'local:pwsh',
            type: 'local',
            name: 'PowerShell',
            options: { command: 'pwsh.exe', args: [], cwd, env: {}, restoreFromPTYID: 'pty-17' },
        },
        savedState: 'screen contents',
        tabTitle: 'pwsh',
        ...extra,
    }
}

function sshPane (extra: Record<string, any> = {}): TokenLike {
    return {
        type: 'app:ssh-tab',
        profile: {
            id: 'ssh:custom:web:1',
            type: 'ssh',
            name: 'web-1',
            options: {
                host: '10.0.0.5',
                port: 2202,
                user: 'deploy',
                auth: 'password',
                password: 'hunter2',
                privateKeys: ['file://C:/Users/me/.ssh/id_ed25519'],
                scripts: [{ expect: 'Password:', send: 'hunter2' }],
                cwd: '/srv/app',
            },
        },
        savedState: { lines: ['secret output'] },
        ...extra,
    }
}

function split (children: any[], ratios: number[], extra: Record<string, any> = {}): TokenLike {
    return { type: 'app:split-tab', orientation: 'h', children, ratios, ...extra }
}

test('collectLeaves follows pane order through nested containers and keeps gaps', () => {
    const token = split([
        localPane('C:\\a'),
        split([null, sshPane()], [0.5, 0.5], { orientation: 'v' }),
        localPane('C:\\b'),
    ], [0.3, 0.4, 0.3])
    const leaves = collectLeaves(token)
    assert.equal(leaves.length, 4)
    assert.equal(leaves[0]?.profile.options.cwd, 'C:\\a')
    assert.equal(leaves[1], null)
    assert.equal(leaves[2]?.type, 'app:ssh-tab')
    assert.equal(leaves[3]?.profile.options.cwd, 'C:\\b')
    assert.deepEqual(collectLeaves(localPane('C:\\a')).length, 1)
})

test('sanitizeToken drops terminal state, PTY ids, login scripts and credentials', () => {
    const clean = sanitizeToken(split([localPane('C:\\work'), sshPane()], [0.5, 0.5]))!
    const text = JSON.stringify(clean)
    assert.ok(!text.includes('hunter2'))
    assert.ok(!text.includes('savedState'))
    assert.ok(!text.includes('screen contents'))
    assert.ok(!text.includes('secret output'))
    assert.ok(!text.includes('restoreFromPTYID'))
    assert.ok(!text.includes('scripts'))

    const [local, ssh] = collectLeaves(clean)
    assert.equal(local!.profile.options.cwd, 'C:\\work')
    assert.equal(ssh!.profile.options.host, '10.0.0.5')
    // The auth *method* and the key *paths* are not secrets and are needed to reconnect
    assert.equal(ssh!.profile.options.auth, 'password')
    assert.deepEqual(ssh!.profile.options.privateKeys, ['file://C:/Users/me/.ssh/id_ed25519'])
})

test('stripSecrets removes secret-looking keys at any depth, including environment variables', () => {
    const result = stripSecrets({
        name: 'x',
        options: {
            env: { PATH: 'C:\\bin', GITHUB_TOKEN: 'ghp_x', DB_PASSWORD: 'p', API_KEY: 'k', EDITOR: 'vim' },
            keyPassphrase: 'pp',
            proxy: [{ host: 'h', clientSecret: 's' }],
            totpSecret: '123',
            otp: '000000',
        },
    })
    assert.deepEqual(result, {
        name: 'x',
        options: {
            env: { PATH: 'C:\\bin', EDITOR: 'vim' },
            proxy: [{ host: 'h' }],
        },
    })
})

test('sanitizeToken does not modify its input and returns plain JSON', () => {
    const source = sshPane()
    const before = JSON.stringify(source)
    const clean = sanitizeToken(source)
    assert.equal(JSON.stringify(source), before)
    assert.deepEqual(clean, JSON.parse(JSON.stringify(clean)))
})

test('sanitizeToken removes panes without a token and renormalises the ratios', () => {
    const clean = sanitizeToken(split([localPane('a'), null, localPane('b')], [0.25, 0.5, 0.25]))!
    assert.equal(clean.children.length, 2)
    assert.deepEqual(clean.ratios, [0.5, 0.5])
})

test('sanitizeToken repairs missing or invalid ratios and orientation', () => {
    const clean = sanitizeToken({ type: 'app:split-tab', orientation: 'x', children: [localPane('a'), localPane('b')], ratios: ['1', -3] })!
    assert.equal(clean.orientation, 'h')
    assert.deepEqual(clean.ratios, [0.5, 0.5])
})

test('sanitizeToken rejects things that are not restorable tokens', () => {
    assert.equal(sanitizeToken(null), null)
    assert.equal(sanitizeToken('app:local-tab'), null)
    assert.equal(sanitizeToken({ profile: {} }), null)
    assert.equal(sanitizeToken({ type: '' }), null)
    assert.equal(sanitizeToken(split([], [])), null)
    assert.equal(sanitizeToken(split([null, { nope: true }], [0.5, 0.5])), null)
    const cyclic: any = { type: 'app:local-tab' }
    cyclic.self = cyclic
    assert.equal(sanitizeToken(cyclic), null)
})

test('sanitizeToken keeps a start-up command only when it is a non-empty string', () => {
    assert.equal(sanitizeToken(localPane('a', { [COMMAND_KEY]: 'npm run dev' }))![COMMAND_KEY], 'npm run dev')
    assert.ok(!(COMMAND_KEY in sanitizeToken(localPane('a', { [COMMAND_KEY]: '   ' }))!))
    assert.ok(!(COMMAND_KEY in sanitizeToken(localPane('a', { [COMMAND_KEY]: 42 }))!))
})

test('sanitizeToken keeps tab presentation fields', () => {
    const clean = sanitizeToken(split([localPane('a')], [1], { tabCustomTitle: 'Build', tabColor: '#f00', tabPinned: true }))!
    assert.equal(clean.tabCustomTitle, 'Build')
    assert.equal(clean.tabColor, '#f00')
    assert.equal(clean.tabPinned, true)
})

test('describeLeaf reports host for remote panes and folder for local ones', () => {
    const ssh = describeLeaf(sshPane())
    assert.equal(ssh.kind, 'ssh')
    assert.equal(ssh.host, 'deploy@10.0.0.5:2202')
    assert.equal(ssh.cwd, '/srv/app')
    assert.equal(ssh.title, 'web-1')
    assert.equal(ssh.acceptsCommand, true)

    const defaultPort = describeLeaf(sshPane({ profile: { type: 'ssh', name: 'n', options: { host: 'example.org', port: 22 } } }))
    assert.equal(defaultPort.host, 'example.org')

    const local = describeLeaf(localPane('C:\\Users\\me\\project'))
    assert.equal(local.kind, 'local')
    assert.equal(local.host, undefined)
    assert.equal(local.cwd, 'C:\\Users\\me\\project')
    assert.equal(local.title, 'pwsh')

    const other = describeLeaf({ type: 'app:settings' })
    assert.equal(other.kind, 'other')
    assert.equal(other.title, 'app:settings')
    assert.equal(other.acceptsCommand, false)
})

test('describeToken prefers the custom title and falls back to pane titles', () => {
    const token = split([localPane('C:\\a'), sshPane()], [0.5, 0.5])
    const plain = describeToken(token)
    assert.equal(plain.title, 'pwsh | web-1')
    assert.equal(plain.host, 'deploy@10.0.0.5:2202')
    assert.equal(plain.cwd, 'C:\\a')
    assert.equal(plain.paneCount, 2)
    assert.equal(describeToken({ ...token, tabTitle: 'auto', tabCustomTitle: 'Mine' }).title, 'Mine')
    assert.equal(describeToken({ ...token, tabTitle: 'auto' }).title, 'auto')
})

test('resolveProfiles swaps in the current profile but keeps the saved folder', () => {
    const token = split([localPane('C:\\saved'), sshPane()], [0.5, 0.5])
    const current: Record<string, any> = {
        'local:pwsh': { id: 'local:pwsh', type: 'local', name: 'PowerShell 7', options: { command: 'C:\\pwsh7\\pwsh.exe', cwd: 'C:\\default' } },
        'ssh:custom:web:1': { id: 'ssh:custom:web:1', type: 'ssh', name: 'web-1', options: { host: '10.0.0.99', user: 'deploy' } },
    }
    const resolved = resolveProfiles(token, id => current[id])
    const [local, ssh] = collectLeaves(resolved)
    assert.equal(local!.profile.name, 'PowerShell 7')
    assert.equal(local!.profile.options.command, 'C:\\pwsh7\\pwsh.exe')
    assert.equal(local!.profile.options.cwd, 'C:\\saved')
    assert.equal(ssh!.profile.options.host, '10.0.0.99')
    assert.equal(ssh!.profile.options.cwd, '/srv/app')

    // neither the saved token nor the live profiles are touched
    assert.equal(collectLeaves(token)[0]!.profile.name, 'PowerShell')
    assert.equal(current['local:pwsh'].options.cwd, 'C:\\default')
    assert.notEqual(local!.profile, current['local:pwsh'])
})

test('resolveProfiles keeps the snapshot when the profile is gone or of another type', () => {
    const token = split([localPane('C:\\saved'), sshPane()], [0.5, 0.5])
    const resolved = resolveProfiles(token, id => id === 'local:pwsh' ? { id, type: 'ssh', options: {} } : null)
    assert.deepEqual(resolved, JSON.parse(JSON.stringify(token)))
})

test('setPaneCommand edits one pane and clears on empty input', () => {
    const token = sanitizeToken(split([localPane('a'), localPane('b')], [0.5, 0.5]))!
    const edited = setPaneCommand(token, 1, 'tail -f app.log')
    assert.equal(collectLeaves(edited)[1]![COMMAND_KEY], 'tail -f app.log')
    assert.ok(!(COMMAND_KEY in collectLeaves(edited)[0]!))
    assert.ok(!(COMMAND_KEY in collectLeaves(token)[1]!))

    const cleared = setPaneCommand(edited, 1, '  ')
    assert.ok(!(COMMAND_KEY in collectLeaves(cleared)[1]!))
    assert.deepEqual(setPaneCommand(token, 7, 'x'), token)
})
