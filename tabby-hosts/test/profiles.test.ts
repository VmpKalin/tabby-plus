import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { HostEntry } from '../src/model/hosts'
import { adoptSSHConfigProfiles, applyDefaults, hostProfileId, matchesFilter, profilesFromHosts, sourceLabel } from '../src/model/profiles'
import { probe, probeAll } from '../src/model/reachability'
import { parseProxyJump } from '../../tabby-electron/src/sshConfigImport'

const source = { id: 's1', path: '/srv/prod/hosts' }
const home = (x: string) => x.replace('~', '/home/me')
const host = (name: string, extra: Partial<HostEntry> = {}): HostEntry => ({ name, address: name, aliases: [], groups: [], ...extra })

test('labels tell files of the same name apart', () => {
    assert.equal(sourceLabel('/srv/prod/hosts'), 'hosts (prod)')
    assert.equal(sourceLabel('C:\\inv\\stage\\hosts'), 'hosts (stage)')
    assert.equal(sourceLabel('hosts'), 'hosts')
})

test('ids depend on the name, not on the address', () => {
    const [a, b] = ['10.0.0.1', '10.0.0.2'].map(address => profilesFromHosts(source, [host('web', { address })], parseProxyJump, home).rows[0].profile)
    assert.equal(a.id, b.id)
    assert.notEqual(a.id, hostProfileId('s2', 'web'))
})

test('a ProxyJump chain becomes hidden profiles linked to each other', () => {
    const { rows, hidden } = profilesFromHosts(source, [host('a', { jump: 'u@one:2200,two' }), host('b', { jump: 'u@one:2200,two' })], parseProxyJump, home)
    assert.equal(hidden.length, 2)
    assert.deepEqual(hidden[0].options, { host: 'one', user: 'u', port: 2200 })
    assert.deepEqual(hidden[1].options, { host: 'two', jumpHost: hidden[0].id })
    assert.equal(rows[0].profile.options.jumpHost, hidden[1].id)
    assert.equal(rows[1].profile.options.jumpHost, hidden[1].id)
})

test('defaults fill gaps only, and the jump host is not sent through itself', () => {
    const entries = [host('bastion'), host('web', { user: 'own', privateKey: '~/k' }), host('db', { jump: 'other' })]
    const built = profilesFromHosts(source, entries, parseProxyJump, home)
    const bastion = built.rows[0].profile.id
    applyDefaults({ ...source, user: 'deploy', port: 2222, privateKey: '~/d', jumpHost: bastion }, built, home)
    const [b, w, d] = built.rows.map(x => x.profile.options)
    assert.deepEqual(b, { host: 'bastion', user: 'deploy', port: 2222, privateKeys: ['/home/me/d'] })
    assert.deepEqual(w, { host: 'web', user: 'own', port: 2222, privateKeys: ['/home/me/k'], jumpHost: bastion })
    assert.equal(d.jumpHost, built.hidden[0].id)
})

test('profiles of an SSH config get this file\'s ids, also in jumpHost', () => {
    const { rows, hidden } = adoptSSHConfigProfiles(source, [
        { id: 'openssh-config:1', name: 'web (.ssh/config)', options: { host: 'w', jumpHost: 'openssh-config:2' } },
        { id: 'openssh-config:2', name: 'u@j (.ssh/config jump)', options: { host: 'j' } },
    ], ' (.ssh/config)')
    assert.equal(rows[0].profile.name, 'web')
    assert.equal(rows[0].profile.options.jumpHost, hidden[0].id)
    assert.ok(hidden[0].id.startsWith('hostfile:s1:'))
})

test('filter: every word, in any field', () => {
    const row = profilesFromHosts(source, [host('web1', { address: '10.0.3.10', user: 'deploy', groups: ['prod'] })], parseProxyJump, home).rows[0]
    assert.ok(matchesFilter(row, ''))
    assert.ok(matchesFilter(row, 'PROD 10.0.3'))
    assert.ok(!matchesFilter(row, 'prod db'))
})

test('probe: an open port answers, a closed one does not', async () => {
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as any).port
    assert.equal(typeof await probe('127.0.0.1', port, 2000), 'number')
    await new Promise(resolve => server.close(resolve))
    assert.equal(await probe('127.0.0.1', port, 2000), null)
})

test('probe gives up after the timeout', async () => {
    // TEST-NET-1: never routed, so it either hangs or is refused at once
    const started = Date.now()
    assert.equal(await probe('192.0.2.1', 22, 200), null)
    assert.ok(Date.now() - started < 1500)
})

test('probeAll stays within the concurrency and stops when cancelled', async () => {
    let running = 0
    let peak = 0
    const seen: string[] = []
    const targets = Array.from({ length: 10 }, (_, i) => ({ id: String(i), host: 'h', port: 22 }))
    await probeAll(targets, id => seen.push(id), {
        concurrency: 3,
        cancelled: () => seen.length >= 6,
        probe: async () => {
            peak = Math.max(peak, ++running)
            await new Promise(resolve => setTimeout(resolve, 1))
            running--
            return 1
        },
    })
    assert.equal(peak, 3)
    assert.equal(seen.length, 6)
})

test('an added SSH config cannot run a program or forward anything, also on hidden jump hosts', () => {
    const { rows, hidden } = adoptSSHConfigProfiles(source, [
        { id: 'openssh-config:1', name: 'web\u202e (.ssh/config)', options: { host: 'w', proxyCommand: 'calc', agentForward: true, x11: true, forwardedPorts: [{ type: 'Dynamic', port: 1080 }], user: 'u' } },
        { id: 'openssh-config:2', name: 'u@j (.ssh/config jump)', options: { host: 'j', proxyCommand: 'calc', agentForward: true } },
    ], ' (.ssh/config)')
    assert.deepEqual(rows[0].profile.options, { host: 'w', user: 'u' })
    assert.equal(rows[0].profile.name, 'web')
    assert.deepEqual(hidden[0].options, { host: 'j' })
})

test('a ProxyJump with something that is no host or user is not used', () => {
    for (const jump of ['-oProxyCommand=calc', '-u@bastion', 'a b@bastion', 'ok,/etc/passwd']) {
        const { rows, hidden } = profilesFromHosts(source, [host('a', { jump })], parseProxyJump, home)
        assert.equal(rows[0].profile.options.jumpHost, undefined, jump)
        assert.deepEqual(hidden, [], jump)
    }
})
