import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RankableItem, formatRelativeTime, parseQuery, rankItems, scoreItem } from '../src/ranking'

const NOW = 1_800_000_000_000
const MINUTE = 60_000

function item (id: string, fields: Partial<RankableItem> = {}): RankableItem {
    return { id, type: 'host', title: id, ...fields }
}

function ids (items: readonly RankableItem[], query: string, options = {}): string[] {
    return rankItems(items, query, options).map(x => x.item.id)
}

// A plausible mix: open tabs and panes, saved hosts with tags and notes, recent folders
const SAMPLE: RankableItem[] = [
    item('tab-api', { type: 'tab', title: 'api-server', host: 'deploy@api-1.prod.example.com', cwd: '/srv/api', detail: 'node · API prod', isOpen: true, lastActivity: NOW - 2 * MINUTE }),
    item('tab-local', { type: 'tab', title: 'zsh', cwd: '/Users/me/projects/tabby-plus', detail: 'vim', isOpen: true, lastActivity: NOW - 1 * MINUTE }),
    item('pane-logs', { type: 'pane', title: 'tail -f app.log', host: 'deploy@api-2.prod.example.com', cwd: '/var/log/app', isOpen: true, lastActivity: NOW - 30 * MINUTE }),
    item('host-db-prod', { title: 'db-prod-1', host: 'postgres@10.0.4.17', detail: 'Production / Databases · #prod · #db', keywords: ['ssh', 'Production', 'Databases', 'prod', 'db', 'postgres', 'primary, do not restart'], lastActivity: NOW - 3 * 24 * 60 * MINUTE }),
    item('host-db-staging', { title: 'db-staging', host: 'postgres@10.1.4.17:2222', detail: 'Staging · #db', keywords: ['ssh', 'Staging', 'db', 'postgres', '2222'] }),
    item('host-bastion', { title: 'bastion', host: 'ops@bastion.example.com', keywords: ['ssh', 'jump', 'ops'], favorite: true }),
    item('host-web', { title: 'web-frontend-3', host: 'www@web3.prod.example.com', detail: 'Production / Web', keywords: ['ssh', 'Production', 'Web', 'nginx'] }),
    item('host-raspberry', { title: 'Raspberry Pi', host: 'pi@192.168.1.40', keywords: ['ssh', 'home'] }),
    item('host-powershell', { title: 'PowerShell', detail: 'Built-in', keywords: ['local', 'pwsh.exe'] }),
    item('folder-tabby', { type: 'folder', title: 'tabby-plus', cwd: 'C:\\Users\\me\\projects\\tabby-plus', lastActivity: NOW - 5 * MINUTE }),
    item('folder-api', { type: 'folder', title: 'api', cwd: '/Users/me/projects/api', lastActivity: NOW - 90 * MINUTE }),
]

describe('parseQuery', () => {
    it('splits words and lowercases them', () => {
        assert.deepEqual(parseQuery('  Prod   DB '), { types: null, tokens: ['prod', 'db'] })
    })

    it('reads a type prefix, with or without a space after it', () => {
        assert.deepEqual(parseQuery('h:prod'), { types: ['host'], tokens: ['prod'] })
        assert.deepEqual(parseQuery('t: api log'), { types: ['tab', 'pane'], tokens: ['api', 'log'] })
        assert.deepEqual(parseQuery('f:'), { types: ['folder'], tokens: [] })
        assert.deepEqual(parseQuery('X:main'), { types: ['tmux'], tokens: ['main'] })
    })

    it('leaves unknown prefixes and Windows drive letters in the query', () => {
        assert.deepEqual(parseQuery('z:foo'), { types: null, tokens: ['z:foo'] })
        assert.deepEqual(parseQuery('c:\\users'), { types: null, tokens: ['c:\\users'] })
    })
})

describe('matching', () => {
    it('requires every word to match, each in any field', () => {
        // "db" is in the title, "postgres" in the host, "production" in a keyword
        assert.deepEqual(ids(SAMPLE, 'db postgres production'), ['host-db-prod'])
        assert.deepEqual(ids(SAMPLE, 'db postgres nomatch'), [])
    })

    it('finds hosts by user, port, group, tag and note', () => {
        assert.deepEqual(ids(SAMPLE, 'www'), ['host-web'])
        assert.deepEqual(ids(SAMPLE, '2222'), ['host-db-staging'])
        assert.deepEqual(ids(SAMPLE, 'databases'), ['host-db-prod'])
        assert.deepEqual(ids(SAMPLE, 'jump'), ['host-bastion'])
        assert.deepEqual(ids(SAMPLE, 'restart'), ['host-db-prod'])
    })

    it('matches a subsequence in title, host and cwd', () => {
        assert.equal(ids(SAMPLE, 'dbst')[0], 'host-db-staging')
        assert.equal(ids(SAMPLE, 'rpi')[0], 'host-raspberry')
        assert.ok(ids(SAMPLE, 'wf3').includes('host-web'))
    })

    it('does not match letters scattered over a long text', () => {
        const scattered = item('x', { title: 'a very long title that has b somewhere and then c' })
        assert.equal(scoreItem(scattered, ['abc']), 0)
    })

    it('does not fuzzy-match notes and other keywords', () => {
        const noted = item('x', { title: 'server', keywords: ['primary, do not restart'] })
        assert.equal(scoreItem(noted, ['pdnr']), 0)
        assert.ok(scoreItem(noted, ['restart']) > 0)
    })

    it('is case-insensitive', () => {
        assert.deepEqual(ids(SAMPLE, 'POWERSHELL'), ['host-powershell'])
    })

    it('narrows to a type with a prefix', () => {
        assert.deepEqual(ids(SAMPLE, 'f:tabby'), ['folder-tabby'])
        assert.deepEqual(ids(SAMPLE, 't:').sort(), ['pane-logs', 'tab-api', 'tab-local'])
        assert.ok(ids(SAMPLE, 'h:prod').every(x => x.startsWith('host-')))
    })
})

describe('ranking', () => {
    it('puts an exact title above a prefix, a word start, a mid-word match and a subsequence', () => {
        const items = [
            item('subsequence', { title: 'a-p-i gateway' }),
            item('mid-word', { title: 'rapid' }),
            item('word-start', { title: 'internal-api' }),
            item('prefix', { title: 'api-server' }),
            item('exact', { title: 'api' }),
        ]
        assert.deepEqual(ids(items, 'api'), ['exact', 'prefix', 'word-start', 'mid-word', 'subsequence'])
    })

    it('prefers contiguous matches to scattered ones', () => {
        const items = [
            item('scattered', { title: 'pre-order-db' }),
            item('contiguous', { title: 'my-prod' }),
        ]
        assert.deepEqual(ids(items, 'prod'), ['contiguous', 'scattered'])
    })

    it('weights title above host above cwd above keywords', () => {
        const items = [
            item('keyword', { title: 'one', keywords: ['prod'] }),
            item('cwd', { title: 'two', cwd: 'prod' }),
            item('host', { title: 'three', host: 'prod' }),
            item('title', { title: 'prod' }),
        ]
        assert.deepEqual(ids(items, 'prod'), ['title', 'host', 'cwd', 'keyword'])
    })

    it('boosts favourites and open items among similar matches', () => {
        const items = [
            item('plain', { title: 'web-1' }),
            item('open', { title: 'web-2', isOpen: true }),
            item('favourite', { title: 'web-3', favorite: true }),
        ]
        assert.deepEqual(ids(items, 'web'), ['favourite', 'open', 'plain'])
    })

    it('does not let a boost beat a clearly better match', () => {
        const items = [
            item('favourite-weak', { title: 'backup', keywords: ['api'], favorite: true }),
            item('strong', { title: 'api' }),
        ]
        assert.deepEqual(ids(items, 'api'), ['strong', 'favourite-weak'])
    })

    it('breaks ties by last activity, then title', () => {
        const items = [
            item('never', { title: 'node-b' }),
            item('old', { title: 'node-c', lastActivity: NOW - 60 * MINUTE }),
            item('recent', { title: 'node-d', lastActivity: NOW - MINUTE }),
            item('never-first', { title: 'node-a' }),
        ]
        assert.deepEqual(ids(items, 'node'), ['recent', 'old', 'never-first', 'never'])
    })

    it('orders a realistic list sensibly', () => {
        // A title that is exactly the query, then the open tab whose title starts with it
        assert.deepEqual(ids(SAMPLE, 'api').slice(0, 2), ['folder-api', 'tab-api'])
        // "prod" as a word in the title beats "prod" in a host name
        assert.equal(ids(SAMPLE, 'prod')[0], 'host-db-prod')
        // Two words across title and host
        assert.equal(ids(SAMPLE, 'log api-2')[0], 'pane-logs')
        // Folder and the tab that is in it; the folder's title is the better match
        assert.deepEqual(ids(SAMPLE, 'tabby').slice(0, 2), ['folder-tabby', 'tab-local'])
    })

    it('respects the limit', () => {
        assert.equal(rankItems(SAMPLE, '', { limit: 3 }).length, 3)
        assert.equal(rankItems(SAMPLE, 'e', { limit: 2 }).length, 2)
    })

    it('does not change its input', () => {
        const before = SAMPLE.map(x => x.id)
        rankItems(SAMPLE, 'prod')
        rankItems(SAMPLE, '')
        assert.deepEqual(SAMPLE.map(x => x.id), before)
    })
})

describe('empty query', () => {
    it('lists favourites, then open items by last activity, then recents, then the rest by title', () => {
        assert.deepEqual(ids(SAMPLE, ''), [
            'host-bastion',
            'tab-local', 'tab-api', 'pane-logs',
            'folder-tabby', 'folder-api', 'host-db-prod',
            'host-db-staging', 'host-powershell', 'host-raspberry', 'host-web',
        ])
    })

    it('puts the focused tab after the other open ones', () => {
        assert.deepEqual(ids(SAMPLE, '', { currentId: 'tab-local' }).slice(0, 4), ['host-bastion', 'tab-api', 'pane-logs', 'tab-local'])
    })

    it('orders favourites by last use', () => {
        const items = [
            item('fav-old', { favorite: true, lastActivity: NOW - 60 * MINUTE }),
            item('fav-never', { favorite: true }),
            item('fav-new', { favorite: true, lastActivity: NOW - MINUTE }),
        ]
        assert.deepEqual(ids(items, ''), ['fav-new', 'fav-old', 'fav-never'])
    })

    it('applies a type prefix on its own', () => {
        assert.deepEqual(ids(SAMPLE, 'f:'), ['folder-tabby', 'folder-api'])
    })
})

describe('performance', () => {
    it('ranks 5000 items for a typical query well within a keystroke', () => {
        const groups = ['Production', 'Staging', 'Development', 'Customers / ACME', 'Lab']
        const roles = ['web', 'api', 'db', 'cache', 'worker', 'bastion', 'build', 'monitor']
        const items: RankableItem[] = []
        for (let i = 0; i < 5000; i++) {
            const role = roles[i % roles.length]
            const group = groups[i % groups.length]
            items.push({
                id: `host:${i}`,
                type: i % 10 === 0 ? 'tab' : 'host',
                title: `${role}-${group.toLowerCase().substring(0, 4)}-${i}`,
                host: `deploy@${role}${i}.${group.toLowerCase().replace(/\W+/g, '-')}.example.com`,
                cwd: i % 10 === 0 ? `/srv/${role}/releases/${i}/current` : undefined,
                detail: `${group} · #${role}`,
                keywords: ['ssh', group, role, 'deploy', `rack ${i % 40}, row ${i % 7}; contact ops before reboot`],
                lastActivity: i % 3 === 0 ? NOW - i * MINUTE : undefined,
                isOpen: i % 10 === 0,
                favorite: i % 250 === 0,
            })
        }

        // First call also builds the per-item cache, as the first keystroke does
        const started = performance.now()
        const first = rankItems(items, 'prod api', { limit: 60 })
        const cold = performance.now() - started

        const queries = ['p', 'pr', 'pro', 'prod', 'prod a', 'prod api', 'dbst 42', 'h:cache lab', 'zzzz', '']
        const startedWarm = performance.now()
        for (const query of queries) {
            rankItems(items, query, { limit: 60 })
        }
        const warm = (performance.now() - startedWarm) / queries.length

        assert.equal(first.length, 60)
        assert.ok(first.every(x => x.item.title.includes('api') && (x.item.title + x.item.host).includes('prod')))
        // Generous bounds for a slow CI machine; on a laptop these take a few milliseconds
        assert.ok(cold < 400, `first query took ${cold.toFixed(1)} ms`)
        assert.ok(warm < 150, `average query took ${warm.toFixed(1)} ms`)
    })
})

describe('formatRelativeTime', () => {
    it('formats ages compactly', () => {
        assert.equal(formatRelativeTime(undefined, NOW), '')
        assert.equal(formatRelativeTime(NOW - 5000, NOW), 'now')
        assert.equal(formatRelativeTime(NOW + 5000, NOW), 'now')
        assert.equal(formatRelativeTime(NOW - 3 * MINUTE, NOW), '3m ago')
        assert.equal(formatRelativeTime(NOW - 59 * MINUTE, NOW), '59m ago')
        assert.equal(formatRelativeTime(NOW - 2 * 60 * MINUTE, NOW), '2h ago')
        assert.equal(formatRelativeTime(NOW - 5 * 24 * 60 * MINUTE, NOW), '5d ago')
        assert.equal(formatRelativeTime(NOW - 21 * 24 * 60 * MINUTE, NOW), '3w ago')
        assert.equal(formatRelativeTime(NOW - 800 * 24 * 60 * MINUTE, NOW), '2y ago')
    })
})
