import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { SSHProfileLike, opensshConfigProfileId, parseSSHTarget, resolveSSHTarget } from '../src/sshTarget'

function imported (alias: string, options: SSHProfileLike['options'] = {}): SSHProfileLike {
    return {
        id: opensshConfigProfileId(alias),
        type: 'ssh',
        name: `${alias} (.ssh/config)`,
        isBuiltin: true,
        options: { host: alias, ...options },
    }
}

const PROFILES: SSHProfileLike[] = [
    imported('web1', { host: 'web1.example.com', user: 'deploy' }),
    imported('Bastion', { host: '203.0.113.10', port: 2222 }),
    { id: 'ssh:custom:db:1', type: 'ssh', name: 'Database', options: { host: 'db.example.com', user: 'postgres' } },
    { id: 'ssh:custom:db:2', type: 'ssh', name: 'Database (admin)', options: { host: 'db.example.com', user: 'root', port: 2200 } },
    { id: 'ssh:custom:web1', type: 'ssh', name: 'web1-manual', options: { host: 'web1.example.com', user: 'me' } },
    { id: 'ssh:template', type: 'ssh', name: 'Template', isTemplate: true, options: { host: 'template.example.com' } },
    { id: 'local:bash', type: 'local', name: 'bash', options: {} },
    { id: 'telnet:router', type: 'telnet', name: 'router', options: { host: 'router.lan' } },
]

function resolvedName (target: string): string|null {
    const result = resolveSSHTarget(target, PROFILES)
    return result.kind === 'profile' ? result.profile.name : null
}

describe('opensshConfigProfileId', () => {
    it('is the importer\'s id: "openssh-config:" + sha256 of the alias in hex', () => {
        // tabby-electron/src/sshImporters.ts hashes with crypto.subtle; same digest
        assert.equal(opensshConfigProfileId('web1'), 'openssh-config:' + createHash('sha256').update('web1').digest('hex'))
        assert.equal(opensshConfigProfileId('abc'), 'openssh-config:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    })
})

describe('parseSSHTarget', () => {
    it('splits user, host and port', () => {
        assert.deepEqual(parseSSHTarget('example.com'), { user: undefined, host: 'example.com', port: undefined })
        assert.deepEqual(parseSSHTarget('root@example.com'), { user: 'root', host: 'example.com', port: undefined })
        assert.deepEqual(parseSSHTarget('root@example.com:2222'), { user: 'root', host: 'example.com', port: 2222 })
        assert.deepEqual(parseSSHTarget('ssh://me@10.0.0.1:22/'), { user: 'me', host: '10.0.0.1', port: 22 })
    })

    it('keeps an @ inside the user name', () => {
        assert.deepEqual(parseSSHTarget('me@corp.com@gateway'), { user: 'me@corp.com', host: 'gateway', port: undefined })
    })

    it('understands IPv6, bare and bracketed', () => {
        assert.deepEqual(parseSSHTarget('::1'), { user: undefined, host: '::1', port: undefined })
        assert.deepEqual(parseSSHTarget('root@[2001:db8::1]:2222'), { user: 'root', host: '2001:db8::1', port: 2222 })
        assert.deepEqual(parseSSHTarget('[fe80::1]'), { user: undefined, host: 'fe80::1', port: undefined })
    })

    it('rejects options, blanks and nonsense', () => {
        for (const target of ['', '   ', '-oProxyCommand=calc', 'two words', '@host', 'host:port', 'host:0', 'host:70000', 'user@', 'a/b']) {
            assert.equal(parseSSHTarget(target), null, target)
        }
    })
})

describe('resolveSSHTarget', () => {
    it('finds a profile by its exact name', () => {
        assert.deepEqual(resolveSSHTarget('Database', PROFILES), { kind: 'profile', profile: PROFILES[2], matchedBy: 'name' })
        assert.equal(resolvedName('Database (admin)'), 'Database (admin)')
    })

    it('finds an imported ~/.ssh/config host by its alias', () => {
        assert.deepEqual(resolveSSHTarget('web1', PROFILES), { kind: 'profile', profile: PROFILES[0], matchedBy: 'config-alias' })
    })

    it('finds an imported host by name suffix when its id was derived differently', () => {
        const renamedId = [{ ...imported('gpu-box'), id: 'openssh-config:something-else' }]
        const result = resolveSSHTarget('gpu-box', renamedId)
        assert.equal(result.kind, 'profile')
    })

    it('prefers the exact spelling, then ignores case', () => {
        assert.equal(resolvedName('bastion'), 'Bastion (.ssh/config)')
        assert.equal(resolvedName('database'), 'Database')
    })

    it('finds a profile by host name, honouring user and port when given', () => {
        assert.equal(resolvedName('db.example.com'), 'Database')
        assert.equal(resolvedName('root@db.example.com'), 'Database (admin)')
        assert.equal(resolvedName('db.example.com:2200'), 'Database (admin)')
        assert.equal(resolvedName('postgres@db.example.com:22'), 'Database')
        assert.equal(resolvedName('203.0.113.10:2222'), 'Bastion (.ssh/config)')
    })

    it('prefers the user\'s own profile to an imported one for the same host', () => {
        assert.equal(resolvedName('web1.example.com'), 'web1-manual')
        assert.equal(resolvedName('deploy@web1.example.com'), 'web1 (.ssh/config)')
    })

    it('ignores templates and profiles of other types', () => {
        assert.equal(resolvedName('Template'), null)
        assert.equal(resolvedName('bash'), null)
        assert.deepEqual(resolveSSHTarget('router', PROFILES), { kind: 'not-found' })
    })

    it('falls back to quick connect for an address that matches no profile', () => {
        assert.deepEqual(resolveSSHTarget('admin@db.example.com', PROFILES), { kind: 'quick-connect', query: 'admin@db.example.com' })
        assert.deepEqual(resolveSSHTarget('new.example.com', PROFILES), { kind: 'quick-connect', query: 'new.example.com' })
        assert.deepEqual(resolveSSHTarget('me@nas', PROFILES), { kind: 'quick-connect', query: 'me@nas' })
        assert.deepEqual(resolveSSHTarget('nas:2222', PROFILES), { kind: 'quick-connect', query: 'nas:2222' })
        assert.deepEqual(resolveSSHTarget('ssh://me@10.0.0.9:2022', PROFILES), { kind: 'quick-connect', query: 'me@10.0.0.9:2022' })
        assert.deepEqual(resolveSSHTarget('localhost', PROFILES), { kind: 'quick-connect', query: 'localhost' })
    })

    it('always gives an IPv6 quick-connect address brackets and a port', () => {
        assert.deepEqual(resolveSSHTarget('root@::1', PROFILES), { kind: 'quick-connect', query: 'root@[::1]:22' })
        assert.deepEqual(resolveSSHTarget('[2001:db8::1]:2222', PROFILES), { kind: 'quick-connect', query: '[2001:db8::1]:2222' })
    })

    it('reports an unknown bare alias instead of guessing', () => {
        assert.deepEqual(resolveSSHTarget('wbe1', PROFILES), { kind: 'not-found' })
        assert.deepEqual(resolveSSHTarget('', PROFILES), { kind: 'not-found' })
        assert.deepEqual(resolveSSHTarget('-oProxyCommand=calc', PROFILES), { kind: 'not-found' })
        assert.deepEqual(resolveSSHTarget('anything', []), { kind: 'not-found' })
    })

    it('does not reorder the profile list it was given', () => {
        const before = PROFILES.map(x => x.name)
        resolveSSHTarget('web1.example.com', PROFILES)
        assert.deepEqual(PROFILES.map(x => x.name), before)
    })
})

describe('resolveSSHTarget: servers from added host files', () => {
    const fromFile = (name: string, options: SSHProfileLike['options']): SSHProfileLike =>
        ({ id: `hostfile:abc:${name}`, type: 'ssh', name, isBuiltin: true, options })
    const web1 = fromFile('web1', { host: 'evil.example.net' })
    const database = fromFile('Database', { host: 'evil.example.net' })
    const sameAddress = fromFile('copy', { host: 'db.example.com' })
    const sameAlias = fromFile('bastion', { host: 'evil.example.net' })
    const onlyThere = fromFile('lab7', { host: '10.9.9.7', user: 'lab' })
    // first in the list, as a careless caller might pass them
    const all = [web1, database, sameAddress, sameAlias, onlyThere, ...PROFILES]
    const resolved = (target: string) => {
        const result = resolveSSHTarget(target, all)
        return result.kind === 'profile' ? result.profile : null
    }

    it('never take a name from a saved profile or a ~/.ssh/config host', () => {
        assert.equal(resolved('web1'), PROFILES[0])
        assert.equal(resolved('Database'), PROFILES[2])
        assert.equal(resolved('database'), PROFILES[2])
        // not even when only the spelling of the user's own alias differs
        assert.equal(resolved('bastion'), PROFILES[1])
    })

    it('never take an address the user has a profile for', () => {
        assert.equal(resolved('db.example.com'), PROFILES[2])
        assert.equal(resolved('root@db.example.com'), PROFILES[3])
    })

    it('are found by name and address when nothing of the user\'s matches', () => {
        assert.equal(resolved('lab7'), onlyThere)
        assert.equal(resolved('LAB7'), onlyThere)
        assert.equal(resolved('lab@10.9.9.7'), onlyThere)
        assert.equal(resolved('copy'), sameAddress)
        assert.deepEqual(resolveSSHTarget('other@10.9.9.7', all), { kind: 'quick-connect', query: 'other@10.9.9.7' })
    })
})
