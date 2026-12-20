import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import {
    Tunnel, bindingsConflict, blockingIssues, connectAddress, describeRoute, exposureWarning, findConflicts, fromForwardConfig,
    newTunnel, normalizeTunnel, normalizeTunnels, openSSHOption, sameForward, suggestionsFromProfiles, toForwardConfig, typeLabel, validateTunnel,
} from '../src/model/tunnel'

const tunnel = (extra: Partial<Tunnel> = {}): Tunnel => ({
    ...newTunnel('t1'), name: 'Postgres', profileId: 'p1', listenPort: 15432, targetHost: 'db.internal', targetPort: 5432, ...extra,
})
const errors = (t: Tunnel) => blockingIssues(t).map(x => x.field)

test('a new tunnel is local, loopback, and starts nothing by itself', () => {
    const fresh = newTunnel('x')
    assert.equal(fresh.type, 'Local')
    assert.equal(fresh.bindAddress, '127.0.0.1')
    assert.equal(fresh.autoStart, false)
    assert.equal(fresh.autoReconnect, false)
    assert.equal(fresh.allowNonLoopback, false)
    assert.deepEqual(errors(fresh).sort(), ['listenPort', 'name', 'profileId', 'targetHost', 'targetPort'])
})

test('a complete tunnel is valid', () => {
    assert.deepEqual(validateTunnel(tunnel()), [])
})

test('port ranges', () => {
    for (const listenPort of [0, -1, 65536, 1.5, NaN]) {
        assert.deepEqual(errors(tunnel({ listenPort })), ['listenPort'], String(listenPort))
    }
    for (const targetPort of [0, 65536, NaN]) {
        assert.deepEqual(errors(tunnel({ targetPort })), ['targetPort'], String(targetPort))
    }
    assert.deepEqual(errors(tunnel({ listenPort: 65535, targetPort: 1 })), [])
    // The server may pick the port of a remote forward; a local listener never gets a random one
    assert.deepEqual(errors(tunnel({ type: 'Remote', listenPort: 0 })), [])
    assert.deepEqual(errors(tunnel({ type: 'Dynamic', listenPort: 0 })), ['listenPort'])
    assert.equal(validateTunnel(tunnel({ listenPort: 80 })).find(x => x.field === 'listenPort')?.level, 'warning')
    assert.equal(validateTunnel(tunnel({ type: 'Remote', listenPort: 80 })).length, 0)
})

test('a dynamic tunnel needs no target', () => {
    assert.deepEqual(errors(tunnel({ type: 'Dynamic', targetHost: '', targetPort: 0 })), [])
})

test('a non-loopback listener needs the explicit checkbox', () => {
    for (const bindAddress of ['0.0.0.0', '::', '192.168.1.5', 'my-laptop']) {
        const blocked = validateTunnel(tunnel({ bindAddress }))
        assert.deepEqual(blocked.map(x => [x.field, x.level]), [['bindAddress', 'error']], bindAddress)
        assert.match(blocked[0].message, /Allow connections from other machines/)
        const allowed = validateTunnel(tunnel({ bindAddress, allowNonLoopback: true }))
        assert.deepEqual(allowed.map(x => [x.field, x.level]), [['bindAddress', 'warning']], bindAddress)
    }
    for (const bindAddress of ['127.0.0.1', '::1', 'localhost', '[::1]']) {
        assert.deepEqual(validateTunnel(tunnel({ bindAddress })), [], bindAddress)
    }
    assert.deepEqual(errors(tunnel({ bindAddress: 'not an address', allowNonLoopback: true })), ['bindAddress'])
})

test('the exposure warning says what is exposed', () => {
    assert.equal(exposureWarning(tunnel()), null)
    assert.match(exposureWarning(tunnel({ bindAddress: '0.0.0.0' }))!, /every network interface/)
    assert.match(exposureWarning(tunnel({ bindAddress: '10.1.2.3' }))!, /10\.1\.2\.3/)
    assert.match(exposureWarning(tunnel({ type: 'Remote', bindAddress: '0.0.0.0' }))!, /server will listen/)
    assert.match(exposureWarning(tunnel({ type: 'Dynamic', bindAddress: '::' }))!, /proxy/)
})

test('target host must be a host', () => {
    for (const targetHost of ['db;rm -rf', 'a b', 'db:5432', '']) {
        assert.deepEqual(errors(tunnel({ targetHost })), ['targetHost'], targetHost)
    }
    assert.deepEqual(errors(tunnel({ targetHost: '2001:db8::1' })), [])
})

test('reading the config keeps known fields only', () => {
    const read = normalizeTunnel({
        id: ' a ', name: '  DB ', profileId: 'p', type: 'Remote', bindAddress: '', listenPort: '8080', targetHost: 'x', targetPort: 80.5,
        allowNonLoopback: 'yes', autoStart: 1, autoReconnect: true, description: 5, password: 'hunter2', privateKey: '---',
    })!
    assert.deepEqual(read, {
        id: 'a', name: 'DB', profileId: 'p', type: 'Remote', bindAddress: '127.0.0.1', listenPort: 8080, targetHost: 'x', targetPort: 0,
        allowNonLoopback: false, autoStart: false, autoReconnect: true, description: '',
    })
    assert.equal(JSON.stringify(read).includes('hunter2'), false)
    assert.equal(normalizeTunnel(null), null)
    assert.equal(normalizeTunnel('x'), null)
    assert.equal(normalizeTunnel({ name: 'no id' }), null)
    assert.equal(normalizeTunnel({ id: 'x', type: 'Bogus' })!.type, 'Local')
    assert.equal(normalizeTunnel({ id: 'x', type: 'Dynamic', targetHost: 'h', targetPort: 5 })!.targetHost, '')
})

test('a config list drops garbage and repeated ids', () => {
    assert.deepEqual(normalizeTunnels([{ id: 'a' }, null, 7, { id: 'a', name: 'again' }, { id: 'b' }]).map(x => x.id), ['a', 'b'])
    assert.deepEqual(normalizeTunnels(undefined), [])
    assert.deepEqual(normalizeTunnels({ id: 'a' }), [])
})

test('conflicting listeners', () => {
    const a = tunnel({ id: 'a', name: 'A' })
    assert.ok(bindingsConflict(a, tunnel({ id: 'b', profileId: 'other' })), 'local tunnels of different profiles share this machine')
    assert.ok(bindingsConflict(a, tunnel({ type: 'Dynamic' })))
    assert.ok(bindingsConflict(a, tunnel({ bindAddress: '0.0.0.0' })))
    assert.ok(bindingsConflict(a, tunnel({ bindAddress: 'localhost' })))
    assert.ok(!bindingsConflict(a, tunnel({ bindAddress: '127.0.0.2' })))
    assert.ok(!bindingsConflict(a, tunnel({ listenPort: 15433 })))
    assert.ok(!bindingsConflict(a, tunnel({ type: 'Remote' })), 'a remote tunnel listens on the server')
    const r = tunnel({ type: 'Remote', listenPort: 8080 })
    assert.ok(bindingsConflict(r, { ...r }))
    assert.ok(!bindingsConflict(r, { ...r, profileId: 'p2' }))
    assert.ok(!bindingsConflict({ ...r, listenPort: 0 }, { ...r, listenPort: 0 }), 'the server picks a free port each time')

    const conflicts = findConflicts([a, tunnel({ id: 'b', name: 'B' }), tunnel({ id: 'c', name: 'C', listenPort: 1 })])
    assert.deepEqual([...conflicts], [['a', ['B']], ['b', ['A']]])
})

test('mapping to a tabby-ssh forward and back', () => {
    assert.deepEqual(toForwardConfig(tunnel({ bindAddress: '[::1]' })), {
        type: 'Local', host: '::1', port: 15432, targetAddress: 'db.internal', targetPort: 5432, description: 'Postgres',
    })
    assert.deepEqual(toForwardConfig(tunnel({ type: 'Dynamic', listenPort: 1080, targetHost: 'x', targetPort: 9 })), {
        type: 'Dynamic', host: '127.0.0.1', port: 1080, targetAddress: '', targetPort: 0, description: 'Postgres',
    })
    assert.equal(toForwardConfig(tunnel({ bindAddress: '*' })).host, '0.0.0.0')

    const profile = { id: 'p9', name: 'bastion' }
    const back = fromForwardConfig({ type: 'Remote', host: '0.0.0.0', port: 8080, targetAddress: 'localhost', targetPort: 3000, description: 'web' }, profile, 'new')
    assert.equal(back.id, 'new')
    assert.equal(back.profileId, 'p9')
    assert.equal(back.name, 'bastion: web')
    assert.equal(back.type, 'Remote')
    assert.equal(back.allowNonLoopback, false, 'an imported non-loopback forward still needs the checkbox')
    assert.equal(back.autoStart, false)
    assert.deepEqual(errors(back), ['bindAddress'])
    assert.equal(fromForwardConfig({ type: 'Local', host: '127.0.0.1', port: 1, targetAddress: 'a', targetPort: 2 }, profile, 'n').name, 'bastion: localhost:1 → a:2')

    const config = toForwardConfig(tunnel())
    assert.deepEqual(toForwardConfig(fromForwardConfig(config, profile, 'x')), { ...config, description: 'bastion: Postgres' })
    assert.ok(sameForward(config, { ...config, description: 'other' }))
    assert.ok(!sameForward(config, { ...config, targetPort: 1 }))
    assert.ok(!sameForward(config, { ...config, type: 'Dynamic' }))
    assert.ok(sameForward({ ...config, type: 'Dynamic' }, { ...config, type: 'Dynamic', targetPort: 1 }))
})

test('suggestions from profile forwards', () => {
    const forward = { type: 'Local', host: '127.0.0.1', port: 15432, targetAddress: 'db.internal', targetPort: 5432, description: '' }
    const profiles = [
        { id: 'p1', name: 'staging', options: { forwardedPorts: [forward, null, { type: 'Dynamic', host: '127.0.0.1', port: 1080 }] } },
        { id: 'p2', name: 'prod', options: { forwardedPorts: [forward] } },
        { name: 'no id', options: { forwardedPorts: [forward] } },
        { id: 'p3', name: 'none', options: {} },
    ]
    const before = JSON.stringify(profiles)
    const suggestions = suggestionsFromProfiles(profiles, [tunnel()])
    assert.deepEqual(suggestions.map(x => [x.profileName, x.label, x.saved]), [
        ['staging', 'localhost:15432 → db.internal:5432', true],
        ['staging', 'SOCKS5 proxy on localhost:1080', false],
        ['prod', 'localhost:15432 → db.internal:5432', false],
    ])
    assert.equal(JSON.stringify(profiles), before, 'profiles are only read')
})

test('display strings', () => {
    assert.equal(connectAddress(tunnel()), 'localhost:15432')
    assert.equal(connectAddress(tunnel({ bindAddress: '0.0.0.0' })), 'localhost:15432')
    assert.equal(connectAddress(tunnel({ bindAddress: '::1' })), '[::1]:15432')
    assert.equal(connectAddress(tunnel({ bindAddress: '192.168.1.5' })), '192.168.1.5:15432')
    assert.equal(connectAddress(tunnel({ type: 'Remote', bindAddress: '0.0.0.0', listenPort: 0 }), 40123), '0.0.0.0:40123')
    assert.equal(describeRoute(tunnel()), 'localhost:15432 → db.internal:5432')
    assert.equal(describeRoute(tunnel({ type: 'Remote', listenPort: 8080, targetHost: 'localhost', targetPort: 3000 })), 'server 127.0.0.1:8080 → localhost:3000 here')
    assert.equal(describeRoute(tunnel({ type: 'Dynamic', listenPort: 1080 })), 'SOCKS5 proxy on localhost:1080')
    assert.equal(openSSHOption(tunnel()), '-L 127.0.0.1:15432:db.internal:5432')
    assert.equal(openSSHOption(tunnel({ type: 'Remote', bindAddress: '::1', targetHost: '::1' })), '-R [::1]:15432:[::1]:5432')
    assert.equal(openSSHOption(tunnel({ type: 'Dynamic', listenPort: 1080 })), '-D 127.0.0.1:1080')
    assert.equal(typeLabel('Dynamic'), 'Dynamic SOCKS (-D)')
})
