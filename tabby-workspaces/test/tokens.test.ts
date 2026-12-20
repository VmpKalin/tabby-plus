import test from 'node:test'
import assert from 'node:assert/strict'
import { COMMAND_KEY, TokenLike, attachesTmux, collectLeaves, describeLeaf, describeToken, isUsableCwd, resolveProfiles, restoreStripped, sanitizeParkedToken, sanitizeToken, setPaneCommand, stripSecrets } from '../src/model/tokens'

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

const ESC = '\x1b'

test('a working directory with control characters is not saved, read back or shown', () => {
    for (const cwd of ['/tmp\nrm -rf ~', '/tmp\r', `/tmp${ESC}[201~`, '/tmp\x00', '/a\tb', '/tmp\x7f']) {
        assert.equal(isUsableCwd(cwd), false, JSON.stringify(cwd))
        const token = { type: 'app:ssh-tab', profile: { id: 'p', type: 'ssh', options: { host: 'h', cwd } } }
        const clean = sanitizeToken(token)!
        assert.equal('cwd' in clean.profile.options, false)
        assert.equal(clean.profile.options.host, 'h')
        // What is already in a config file written by an earlier version
        assert.equal(describeLeaf(token).cwd, undefined)
        assert.equal(describeToken(token).cwd, undefined)
        const resolved = resolveProfiles(token, () => ({ id: 'p', type: 'ssh', options: { host: 'h2', cwd: '/srv' } }))
        assert.equal(resolved.profile.options.cwd, '/srv')
    }
    assert.ok(isUsableCwd('/home/zoë/my project'))
    assert.ok(isUsableCwd('C:\\Users\\dev'))
    assert.equal(isUsableCwd(''), false)
    assert.equal(isUsableCwd(null), false)
    const kept = sanitizeToken({ type: 'app:local-tab', profile: { options: { cwd: '/home/zoë/my project' } } })!
    assert.equal(kept.profile.options.cwd, '/home/zoë/my project')
})

test('a pane inside a split loses a hostile working directory too', () => {
    const clean = sanitizeToken({
        type: 'app:split-tab',
        orientation: 'h',
        ratios: [0.5, 0.5],
        children: [
            { type: 'app:local-tab', profile: { options: { cwd: '/ok' } } },
            { type: 'app:ssh-tab', profile: { options: { host: 'h', cwd: '/x\nid' } } },
        ],
    })!
    assert.equal(clean.children[0].profile.options.cwd, '/ok')
    assert.equal('cwd' in clean.children[1].profile.options, false)
})

const parkedSource = {
    type: 'app:ssh-tab',
    savedState: { buffer: 'screen contents', token: 'kept: this is terminal state, not a profile' },
    profile: {
        id: 'ssh:custom:db',
        type: 'ssh',
        name: 'db',
        options: {
            host: 'db.internal',
            user: 'ops',
            password: 'hunter2',
            privateKeyPassphrase: 'pp',
            cwd: '/var/log',
            scripts: [{ expect: 'Password:', send: 'hunter2' }],
            restoreFromPTYID: 'pty-1',
            env: { LANG: 'C', API_TOKEN: 'abc' },
        },
    },
}

test('a parked token is stored without credentials and login scripts but with its terminal state', () => {
    const clean = sanitizeParkedToken(parkedSource)!
    const text = JSON.stringify(clean.profile)
    assert.ok(!text.includes('hunter2'))
    assert.ok(!text.includes('abc'))
    assert.ok(!text.includes('pp'))
    assert.equal('scripts' in clean.profile.options, false)
    assert.deepEqual(clean.profile.options.env, { LANG: 'C' })
    assert.equal(clean.profile.options.cwd, '/var/log')
    assert.equal(clean.profile.options.restoreFromPTYID, 'pty-1')
    assert.deepEqual(clean.savedState, parkedSource.savedState)
    // the source is not modified
    assert.equal(parkedSource.profile.options.password, 'hunter2')
    assert.equal(sanitizeParkedToken(null), null)
    assert.equal(sanitizeParkedToken({ profile: {} }), null)
})

test('a parked split is cleaned pane by pane', () => {
    const clean = sanitizeParkedToken({ type: 'app:split-tab', orientation: 'v', ratios: [1, 1], children: [parkedSource, { ...parkedSource, savedState: 's2' }] })!
    assert.ok(!JSON.stringify(clean.children.map((x: TokenLike) => x.profile)).includes('hunter2'))
    assert.equal(clean.children[1].savedState, 's2')
    assert.equal(clean.orientation, 'v')
})

test('what was stripped from a parked token comes back from the current profile only', () => {
    const stored = sanitizeParkedToken({
        ...parkedSource,
        profile: { ...parkedSource.profile, options: { ...parkedSource.profile.options, tmuxSession: 'work' } },
    })!
    const current = {
        id: 'ssh:custom:db',
        type: 'ssh',
        name: 'db renamed',
        options: {
            host: 'db2.internal',
            user: 'ops',
            password: 'new-password',
            scripts: [{ expect: 'Password:', send: 'new-password' }],
            env: { LANG: 'en_US.UTF-8', API_TOKEN: 'xyz', OTHER: '1' },
            tmuxSession: null,
        },
    }
    const restored = restoreStripped(stored, id => id === current.id ? current : null)
    // secrets and scripts from the profile as it is now
    assert.equal(restored.profile.options.password, 'new-password')
    assert.deepEqual(restored.profile.options.scripts, current.options.scripts)
    assert.equal(restored.profile.options.env.API_TOKEN, 'xyz')
    // a passphrase the profile no longer has is not invented
    assert.equal('privateKeyPassphrase' in restored.profile.options, false)
    // everything else stays as the tab had it
    assert.equal(restored.profile.options.host, 'db.internal')
    assert.equal(restored.profile.name, 'db')
    assert.equal(restored.profile.options.tmuxSession, 'work')
    assert.equal(restored.profile.options.env.LANG, 'C')
    assert.equal('OTHER' in restored.profile.options.env, false)
    assert.deepEqual(restored.savedState, parkedSource.savedState)
    // the stored token is not modified
    assert.equal('password' in stored.profile.options, false)

    // no such profile any more, or one of another type: left as stored
    assert.deepEqual(restoreStripped(stored, () => null), stored)
    assert.deepEqual(restoreStripped(stored, () => ({ ...current, type: 'local' })), stored)
})

test('attachesTmux recognises SSH tmux profiles and local tmux clients', () => {
    assert.ok(attachesTmux({ type: 'ssh', options: { host: 'h', tmuxSession: 'work' } }))
    assert.ok(attachesTmux({ type: 'ssh', options: { host: 'h', tmuxSession: '' } }))
    assert.ok(!attachesTmux({ type: 'ssh', options: { host: 'h', tmuxSession: null } }))
    assert.ok(!attachesTmux({ type: 'ssh', options: { host: 'h' } }))
    assert.ok(attachesTmux({ type: 'local', options: { command: '/opt/homebrew/bin/tmux', args: ['-u', 'new-session', '-A', '-s', 'main'] } }))
    assert.ok(attachesTmux({ type: 'local', options: { command: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu', '--exec', 'tmux', '-u', 'new-session', '-A', '-s', 'main'] } }))
    assert.ok(!attachesTmux({ type: 'local', options: { command: '/bin/zsh', args: ['-l'] } }))
    assert.ok(!attachesTmux({ type: 'local', options: { command: '/usr/bin/tmuxinator' } }))
    assert.ok(!attachesTmux(null))
    assert.ok(!attachesTmux({}))
})

test('a tmux pane takes no start-up command', () => {
    const pane = describeLeaf({ type: 'app:ssh-tab', profile: { options: { host: 'h', tmuxSession: 'work' } }, [COMMAND_KEY]: 'htop' })
    assert.equal(pane.tmux, true)
    assert.equal(pane.acceptsCommand, false)
    const plain = describeLeaf({ type: 'app:ssh-tab', profile: { options: { host: 'h' } }, [COMMAND_KEY]: 'htop' })
    assert.equal(plain.tmux, false)
    assert.equal(plain.acceptsCommand, true)
})
