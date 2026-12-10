import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { copiedProfileName, isLinkedProfile, planImportedCopies } from '../src/importCopy.ts'
import type { CopyableProfile } from '../src/importCopy.ts'

const linked = (): CopyableProfile[] => [
    { id: 'openssh-config:jump', type: 'ssh', name: 'jump (.ssh/config)', group: 'Imported from .ssh/config', options: { host: 'jump.example.com', user: 'j' } },
    { id: 'openssh-config:hop', type: 'ssh', name: 'a@b:22 (.ssh/config jump)', group: 'Imported from .ssh/config', options: { host: 'b', user: 'a', port: 22, jumpHost: 'openssh-config:jump' } },
    { id: 'openssh-config:web', type: 'ssh', name: 'web (.ssh/config)', group: 'Imported from .ssh/config', options: { host: 'web.example.com', port: 2222, jumpHost: 'openssh-config:hop', privateKeys: ['/k/one'] } },
    { id: 'openssh-config:solo', type: 'ssh', name: 'solo (.ssh/config)', group: 'Imported from .ssh/config', options: { host: 'solo' } },
]

function idGenerator () {
    let n = 0
    return (name: string) => `ssh:custom:${name}:${++n}`
}

/** Applies a plan the way the settings page does */
function apply (existing: CopyableProfile[], plan: ReturnType<typeof planImportedCopies>): CopyableProfile[] {
    return [...existing.map(p => plan.update.find(u => u.id === p.id) ?? p), ...plan.create]
}

describe('copying imported hosts', () => {
    it('names and recognises linked profiles', () => {
        assert.equal(copiedProfileName('web (.ssh/config)'), 'web')
        assert.equal(copiedProfileName('a@b:22 (.ssh/config jump)'), 'a@b:22')
        assert.equal(copiedProfileName('plain'), 'plain')
        assert.equal(isLinkedProfile({ id: 'openssh-config:abc' }), true)
        assert.equal(isLinkedProfile({ id: 'ssh:custom:x:1' }), false)
        assert.equal(isLinkedProfile({}), false)
    })

    it('creates an editable copy with a new id, the plain name and the given group', () => {
        const plan = planImportedCopies(linked(), [], ['openssh-config:solo'], 'group-1', idGenerator())
        assert.deepEqual(plan, {
            create: [{
                id: 'ssh:custom:solo:1',
                type: 'ssh',
                name: 'solo',
                group: 'group-1',
                options: { host: 'solo' },
                importedFrom: { id: 'openssh-config:solo', options: { host: 'solo' } },
            }],
            update: [],
            unchanged: 0,
        })
    })

    it('copies the jump chain along and links the copies to each other', () => {
        const plan = planImportedCopies(linked(), [], ['openssh-config:web'], undefined, idGenerator())
        const byName = Object.fromEntries(plan.create.map(p => [p.name, p]))
        assert.deepEqual(Object.keys(byName).sort(), ['a@b:22', 'jump', 'web'])
        assert.equal(byName.web.options!.jumpHost, byName['a@b:22'].id)
        assert.equal(byName['a@b:22'].options!.jumpHost, byName.jump.id)
        assert.equal(byName.jump.options!.jumpHost, undefined)
        // the snapshot keeps the imported value, so a later re-copy can tell what the user changed
        assert.equal(byName.web.importedFrom!.options.jumpHost, 'openssh-config:hop')
        for (const profile of plan.create) {
            assert.ok(!profile.id!.startsWith('openssh-config:'))
        }
    })

    it('does nothing when copying twice', () => {
        const all = linked().map(p => p.id!)
        const first = planImportedCopies(linked(), [], all, 'g', idGenerator())
        assert.equal(first.create.length, 4)
        const second = planImportedCopies(linked(), apply([], first), all, 'g', idGenerator())
        assert.deepEqual(second, { create: [], update: [], unchanged: 4 })
    })

    it('reuses an existing copy of the jump host instead of creating another', () => {
        const first = planImportedCopies(linked(), [], ['openssh-config:jump'], 'g', idGenerator())
        const existing = apply([], first)
        const second = planImportedCopies(linked(), existing, ['openssh-config:web'], 'g', idGenerator())
        assert.deepEqual(second.create.map(p => p.name).sort(), ['a@b:22', 'web'])
        assert.equal(second.create.find(p => p.name === 'a@b:22')!.options!.jumpHost, existing[0].id)
    })

    it('never touches profiles that are not copies', () => {
        const manual: CopyableProfile[] = [{ id: 'ssh:custom:web:9', type: 'ssh', name: 'web', options: { host: 'web.example.com' } }]
        const plan = planImportedCopies(linked(), manual, ['openssh-config:solo', 'openssh-config:web'], 'g', idGenerator())
        assert.equal(plan.update.length, 0)
        assert.ok(plan.create.every(p => p.id !== 'ssh:custom:web:9'))
        assert.deepEqual(manual, [{ id: 'ssh:custom:web:9', type: 'ssh', name: 'web', options: { host: 'web.example.com' } }])
    })

    it('on re-copy, updates what the user left alone and keeps what the user changed', () => {
        const ids = ['openssh-config:web']
        const existing = apply([], planImportedCopies(linked(), [], ids, 'g', idGenerator()))
        const web = existing.find(p => p.name === 'web')!
        // the user renames the profile, moves it, changes the port and adds an option of their own
        web.name = 'Web (prod)'
        web.group = 'my-group'
        web.color = '#ff0000'
        web.options!.port = 2200
        web.options!.scripts = [{ expect: '$', send: 'ls' }]

        // meanwhile ~/.ssh/config changes host, port and keys, and drops nothing else
        const changed = linked()
        const source = changed.find(p => p.id === 'openssh-config:web')!
        source.options = { ...source.options, host: 'web2.example.com', port: 2022, privateKeys: ['/k/two'], user: 'deploy' }

        const plan = planImportedCopies(changed, existing, ids, 'other-group', idGenerator())
        assert.equal(plan.create.length, 0)
        assert.equal(plan.update.length, 1)
        assert.equal(plan.unchanged, 2)
        const updated = plan.update[0]
        assert.equal(updated.id, web.id)
        assert.equal(updated.name, 'Web (prod)')
        assert.equal(updated.group, 'my-group')
        assert.equal(updated.color, '#ff0000')
        assert.deepEqual(updated.options, {
            host: 'web2.example.com', // followed the file
            port: 2200, // user's edit kept
            privateKeys: ['/k/two'],
            user: 'deploy', // new in the file
            jumpHost: web.options!.jumpHost,
            scripts: [{ expect: '$', send: 'ls' }],
        })
        assert.deepEqual(updated.importedFrom, { id: 'openssh-config:web', options: source.options })

        // third run: nothing left to do, and the port edit is still protected
        const third = planImportedCopies(changed, apply(existing, plan), ids, 'g', idGenerator())
        assert.deepEqual(third, { create: [], update: [], unchanged: 3 })
    })

    it('removes an option that disappeared from the file only if the user had not changed it', () => {
        const ids = ['openssh-config:web']
        const existing = apply([], planImportedCopies(linked(), [], ids, 'g', idGenerator()))
        const web = existing.find(p => p.name === 'web')!
        web.options!.privateKeys = ['/k/mine']

        const changed = linked()
        changed.find(p => p.id === 'openssh-config:web')!.options = { host: 'web.example.com' }
        const [updated] = planImportedCopies(changed, existing, ids, 'g', idGenerator()).update
        assert.deepEqual(updated.options, { host: 'web.example.com', privateKeys: ['/k/mine'] })
    })

    it('ignores ids that are not imported', () => {
        assert.deepEqual(planImportedCopies(linked(), [], ['openssh-config:gone', 'whatever'], 'g', idGenerator()), { create: [], update: [], unchanged: 0 })
    })
})
