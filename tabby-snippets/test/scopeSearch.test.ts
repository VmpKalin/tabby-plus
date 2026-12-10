import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Snippet } from '../src/core/model.ts'
import { hostPatternMatches, isScoped, scopeState } from '../src/core/scope.ts'
import { matchQuality, searchSnippets } from '../src/core/search.ts'

const snippet = (id: string, extra: Partial<Snippet> = {}): Snippet => ({ id, name: id, command: 'true', ...extra })

describe('hostPatternMatches', () => {
    it('matches exact names case-insensitively', () => {
        assert.ok(hostPatternMatches('Web1.Example.com', { host: 'web1.example.COM' }))
        assert.ok(!hostPatternMatches('web1.example.com', { host: 'web2.example.com' }))
    })

    it('supports * and ? and anchors the whole name', () => {
        assert.ok(hostPatternMatches('*.prod.example.com', { host: 'db1.prod.example.com' }))
        assert.ok(!hostPatternMatches('*.prod.example.com', { host: 'db1.prod.example.com.evil.org' }))
        assert.ok(hostPatternMatches('web?', { host: 'web1' }))
        assert.ok(!hostPatternMatches('web?', { host: 'web10' }))
        assert.ok(hostPatternMatches('10.0.*', { host: '10.0.3.7' }))
    })

    it('treats regex metacharacters literally', () => {
        assert.ok(!hostPatternMatches('a.b', { host: 'axb' }))
        assert.ok(hostPatternMatches('[::1]', { host: '[::1]' }))
        assert.ok(!hostPatternMatches('(a|b)+', { host: 'a' }))
    })

    it('takes a list separated by commas or spaces', () => {
        assert.ok(hostPatternMatches('alpha, beta  gamma', { host: 'gamma' }))
        assert.ok(!hostPatternMatches('alpha, beta', { host: 'gamma' }))
    })

    it('excludes with !', () => {
        assert.ok(hostPatternMatches('*.example.com !db*', { host: 'web.example.com' }))
        assert.ok(!hostPatternMatches('*.example.com !db*', { host: 'db1.example.com' }))
        assert.ok(hostPatternMatches('!*.prod', { host: 'x.dev' }))
        assert.ok(!hostPatternMatches('!*.prod', { host: 'x.prod' }))
    })

    it('matches user@host patterns against the user as well', () => {
        assert.ok(hostPatternMatches('root@*', { host: 'box', user: 'root' }))
        assert.ok(!hostPatternMatches('root@*', { host: 'box', user: 'dev' }))
        assert.ok(!hostPatternMatches('root@*', { host: 'box' }))
        assert.ok(!hostPatternMatches('!root@*', { host: 'box', user: 'root' }))
    })

    it('never matches without a host or with an empty pattern', () => {
        assert.ok(!hostPatternMatches('*', {}))
        assert.ok(!hostPatternMatches('*', { host: ' ' }))
        assert.ok(!hostPatternMatches('', { host: 'box' }))
        assert.ok(!hostPatternMatches(' , ! ', { host: 'box' }))
    })
})

describe('scopeState', () => {
    it('calls a snippet without a usable scope global', () => {
        for (const scope of [undefined, {}, { profileIds: [] }, { hostPattern: '  ' }]) {
            assert.equal(scopeState(snippet('a', { scope }), { host: 'x' }), 'global')
            assert.ok(!isScoped(snippet('a', { scope })))
        }
        assert.equal(scopeState(snippet('a'), null), 'global')
    })

    it('matches on the profile id', () => {
        const scoped = snippet('a', { scope: { profileIds: ['ssh:custom:one', 'ssh:custom:two'] } })
        assert.equal(scopeState(scoped, { profileId: 'ssh:custom:two' }), 'match')
        assert.equal(scopeState(scoped, { profileId: 'ssh:custom:three', host: 'x' }), 'mismatch')
        assert.equal(scopeState(scoped, {}), 'mismatch')
    })

    it('matches on profile OR host pattern', () => {
        const scoped = snippet('a', { scope: { profileIds: ['p1'], hostPattern: '*.staging' } })
        assert.equal(scopeState(scoped, { profileId: 'p1', host: 'elsewhere' }), 'match')
        assert.equal(scopeState(scoped, { profileId: 'p2', host: 'db.staging' }), 'match')
        assert.equal(scopeState(scoped, { profileId: 'p2', host: 'db.prod' }), 'mismatch')
    })

    it('is a mismatch when there is no terminal at all', () => {
        assert.equal(scopeState(snippet('a', { scope: { hostPattern: '*' } }), null), 'mismatch')
    })
})

describe('matchQuality', () => {
    it('ranks exact > prefix > word start > inside > letters in order > nothing', () => {
        const q = (term: string, text: string) => matchQuality(term, text, true)
        const ranked = [q('logs', 'logs'), q('logs', 'logs tail'), q('logs', 'docker logs'), q('ogs', 'docker logs'), q('dklg', 'docker logs')]
        assert.deepEqual(ranked, ranked.slice().sort((a, b) => b - a))
        assert.equal(new Set(ranked).size, ranked.length)
        assert.ok(ranked.every(x => x > 0))
        assert.equal(q('xyz', 'docker logs'), 0)
        assert.equal(q('sgol', 'docker logs'), 0)
    })

    it('only does letters-in-order when asked, and not for single letters', () => {
        assert.equal(matchQuality('dklg', 'docker logs', false), 0)
        assert.ok(matchQuality('dl', 'docker logs', true) > 0)
        assert.equal(matchQuality('z', 'docker logs', true), 0)
        assert.equal(matchQuality('', 'x', true), 0)
        assert.equal(matchQuality('x', '', true), 0)
    })

    it('prefers letters at word starts over scattered ones', () => {
        assert.ok(matchQuality('dl', 'docker logs', true) > matchQuality('oe', 'docker logs', true))
    })
})

describe('searchSnippets', () => {
    const all = [
        snippet('tail', { name: 'Tail container logs', command: 'docker logs -f {{container}}', group: 'Docker', tags: ['containers'] }),
        snippet('ps', { name: 'List containers', command: `docker ps --format '{{.Names}}'`, group: 'Docker' }),
        snippet('pods', { name: 'Pods', command: 'kubectl get pods -n {{ns}}', group: 'Kubernetes', tags: ['k8s'] }),
        snippet('disk', { name: 'Disk usage', command: 'df -h', description: 'free space per filesystem' }),
        snippet('prod', { name: 'Restart app', command: 'systemctl restart app', scope: { hostPattern: '*.prod' } }),
        snippet('mine', { name: 'Profile only', command: 'uptime', scope: { profileIds: ['p1'] } }),
    ]
    const found = (query: string, context: any = { host: 'x.dev', profileId: 'p0' }, scopeMode?: 'filter'|'rank') =>
        searchSnippets(all, query, context, { scopeMode }).map(x => x.snippet.id)

    it('returns unscoped snippets in stored order for an empty query', () => {
        assert.deepEqual(found(''), ['tail', 'ps', 'pods', 'disk'])
        assert.deepEqual(found('   '), ['tail', 'ps', 'pods', 'disk'])
    })

    it('puts snippets scoped to this terminal first', () => {
        assert.deepEqual(found('', { host: 'web.prod', profileId: 'p1' }), ['prod', 'mine', 'tail', 'ps', 'pods', 'disk'])
    })

    it('hides snippets scoped elsewhere, or ranks them last in rank mode', () => {
        assert.deepEqual(found('', { host: 'web.prod' }, 'rank'), ['prod', 'tail', 'ps', 'pods', 'disk', 'mine'])
        assert.deepEqual(found('restart'), [])
        assert.deepEqual(found('restart', { host: 'x.dev' }, 'rank'), ['prod'])
        assert.deepEqual(found('', null), ['tail', 'ps', 'pods', 'disk'])
    })

    it('searches name, group, tags, command text and description', () => {
        assert.deepEqual(found('pods'), ['pods'])
        assert.deepEqual(found('kubernetes'), ['pods'])
        assert.deepEqual(found('k8s'), ['pods'])
        assert.deepEqual(found('kubectl'), ['pods'])
        assert.deepEqual(found('filesystem'), ['disk'])
    })

    it('is case-insensitive and needs every term to match something', () => {
        assert.deepEqual(found('DOCKER LOGS'), ['tail'])
        assert.deepEqual(found('docker nothing'), [])
    })

    it('ranks a name match above a command-text match', () => {
        const items = [
            snippet('cmd', { name: 'Follow output', command: 'journalctl logs' }),
            snippet('name', { name: 'Logs', command: 'tail -f x' }),
        ]
        assert.deepEqual(searchSnippets(items, 'logs', null).map(x => x.snippet.id), ['name', 'cmd'])
    })

    it('matches names fuzzily but command text only by substring', () => {
        assert.deepEqual(found('tcl'), ['tail'])
        assert.deepEqual(found('dkr'), ['tail', 'ps'])
        assert.deepEqual(found('sysres', { host: 'a.prod' }), [])
    })

    it('finds literal braces and symbols in command text', () => {
        assert.deepEqual(found('{{.Names}}'), ['ps'])
        assert.deepEqual(found('-h'), ['disk'])
    })

    it('lets scope break ties but not beat a clearly better match', () => {
        const items = [
            snippet('global', { name: 'restart nginx' }),
            snippet('scoped', { name: 'restart nginx', scope: { hostPattern: '*.prod' } }),
            snippet('exact', { name: 'nginx' }),
        ]
        assert.deepEqual(searchSnippets(items, 'nginx', { host: 'a.prod' }).map(x => x.snippet.id), ['exact', 'scoped', 'global'])
    })

    it('reports the scope state with each match', () => {
        assert.deepEqual(searchSnippets(all, '', { host: 'a.prod' }, { scopeMode: 'rank' }).map(x => x.scope),
            ['match', 'global', 'global', 'global', 'global', 'mismatch'])
    })
})
