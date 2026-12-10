import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyProfileMeta, compactProfileMeta, formatTags, isEmptyProfileMeta, parseTags, profileHost, profileSearchFields, readProfileMeta } from '../src/profileMeta'
import { rankItems } from '../src/ranking'

describe('parseTags', () => {
    it('splits on commas and lines, trims, drops # and blanks', () => {
        assert.deepEqual(parseTags(' prod, #db ,,eu-west\n#Customer A '), ['prod', 'db', 'eu-west', 'Customer A'])
    })

    it('removes repeats, ignoring case, keeping the first spelling', () => {
        assert.deepEqual(parseTags('Prod, prod, PROD, db'), ['Prod', 'db'])
    })

    it('round-trips through formatTags', () => {
        assert.deepEqual(parseTags(formatTags(['a', 'b c'])), ['a', 'b c'])
        assert.deepEqual(parseTags(''), [])
    })
})

describe('readProfileMeta', () => {
    it('reads the three keys from a profile object', () => {
        const profile = { id: 'x', name: 'n', tags: ['a', 'b'], notes: 'hello', favorite: true, options: {} }
        assert.deepEqual(readProfileMeta(profile), { tags: ['a', 'b'], notes: 'hello', favorite: true })
    })

    it('tolerates missing and malformed values', () => {
        assert.deepEqual(readProfileMeta(undefined), { tags: [], notes: '', favorite: false })
        assert.deepEqual(readProfileMeta({ tags: 'a,b', notes: 5, favorite: 'yes' }), { tags: [], notes: '', favorite: false })
        assert.deepEqual(readProfileMeta({ tags: ['a', 7, null, ' a ', '#b'] }), { tags: ['a', 'b'], notes: '', favorite: false })
    })
})

describe('applyProfileMeta', () => {
    it('sets the keys on a copy and keeps every other key', () => {
        const profile = { id: 'ssh:1', type: 'ssh', name: 'web', options: { host: 'h' }, somethingElse: 1 }
        const result = applyProfileMeta(profile, { tags: ['prod'], notes: 'careful', favorite: true })
        assert.deepEqual(result, { id: 'ssh:1', type: 'ssh', name: 'web', options: { host: 'h' }, somethingElse: 1, tags: ['prod'], notes: 'careful', favorite: true })
        assert.equal('tags' in profile, false)
    })

    it('removes keys that are back to empty', () => {
        const profile = { id: 'ssh:1', name: 'web', tags: ['old'], notes: 'old', favorite: true }
        assert.deepEqual(applyProfileMeta(profile, { tags: [], notes: '  ', favorite: false }), { id: 'ssh:1', name: 'web' })
    })
})

describe('compactProfileMeta / isEmptyProfileMeta', () => {
    it('stores only what is set', () => {
        assert.deepEqual(compactProfileMeta({ tags: [], notes: '', favorite: true }), { favorite: true })
        assert.equal(isEmptyProfileMeta({ tags: [], notes: ' \n', favorite: false }), true)
        assert.equal(isEmptyProfileMeta({ tags: ['a'], notes: '', favorite: false }), false)
    })
})

describe('profileHost', () => {
    it('shows user@host and a non-default port', () => {
        assert.equal(profileHost({ type: 'ssh', name: 'a', options: { host: 'h.example.com', user: 'root', port: 22 } }), 'root@h.example.com')
        assert.equal(profileHost({ type: 'ssh', name: 'a', options: { host: 'h.example.com', port: 2222 } }), 'h.example.com:2222')
        assert.equal(profileHost({ type: 'telnet', name: 'a', options: { host: 'router', port: 23 } }), 'router')
        assert.equal(profileHost({ type: 'local', name: 'bash', options: { command: 'bash' } }), undefined)
        assert.equal(profileHost({ type: 'serial', name: 'usb', options: { port: 'COM3' } }), undefined)
        assert.equal(profileHost({ type: 'ssh', name: 'broken' }), undefined)
    })
})

describe('profileSearchFields', () => {
    const profile = { id: 'ssh:1', type: 'ssh', name: 'db-prod-1', options: { host: '10.0.4.17', user: 'postgres', port: 2222 } }
    const meta = { tags: ['prod', 'db'], notes: 'Primary. Do not restart without telling ops.\nSecond line.', favorite: false }
    const fields = profileSearchFields(profile, meta, ['Customers', 'ACME'], '10.0.4.17')

    it('shows group path, tags and the first line of the note', () => {
        assert.equal(fields.host, 'postgres@10.0.4.17:2222')
        assert.equal(fields.detail, 'Customers / ACME · #prod · #db · Primary. Do not restart without telling ops.')
    })

    it('shortens a long note in the detail but keeps all of it searchable', () => {
        const long = profileSearchFields(profile, { ...meta, notes: 'x'.repeat(200) + ' needle' }, [])
        assert.ok(long.detail!.length < 120)
        assert.ok(long.detail!.endsWith('…'))
        assert.ok(long.keywords.some(x => x.includes('needle')))
    })

    it('makes type, user, port, groups, tags and note searchable', () => {
        for (const word of ['ssh', 'postgres', '2222', 'Customers', 'ACME', 'prod', 'db']) {
            assert.ok(fields.keywords.includes(word), word)
        }
        assert.ok(fields.keywords.some(x => x.includes('Second line')))
    })

    it('has nothing to show for a bare profile', () => {
        const bare = profileSearchFields({ type: 'local', name: 'bash' }, { tags: [], notes: '', favorite: false }, [])
        assert.deepEqual(bare, { host: undefined, detail: undefined, keywords: ['local'] })
    })

    it('is found by the switcher ranking through each of those fields', () => {
        const item = { id: 'host:ssh:1', type: 'host', title: profile.name, ...fields }
        const other = { id: 'host:other', type: 'host', title: 'web', host: 'www@web', keywords: ['ssh'] }
        for (const query of ['db-prod', '10.0.4', 'postgres', '2222', 'acme', 'customers db', 'prod postgres', 'restart ops', 'second line']) {
            assert.deepEqual(rankItems([other, item], query).map(x => x.item.id), ['host:ssh:1'], query)
        }
    })
})
