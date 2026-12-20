import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { encodeCastHeader } from '../src/model/asciicast'
import { echoesTypedInput } from '../src/model/echo'
import { WriteBudget, isLogFileName, isOwnLogHead, megabytes, planRetention, shouldRotate } from '../src/model/limits'
import { confirmedRules, globMatch, matchesAnyRule, normalizeRules, ruleKey } from '../src/model/rules'

describe('backpressure', () => {
    it('accepts until the limit, then drops until half is written', () => {
        const b = new WriteBudget(100)
        assert.equal(b.accepts(), true)
        b.add(60)
        assert.equal(b.accepts(), true)
        b.add(60)
        assert.equal(b.accepts(), false)
        b.drop(500)
        b.done(60)
        // 60 pending: still above the resume mark
        assert.equal(b.accepts(), false)
        assert.equal(b.takeDropped(), 0)
        b.drop(10)
        b.done(20)
        assert.equal(b.accepts(), true)
        assert.equal(b.takeDropped(), 510)
        assert.equal(b.takeDropped(), 0)
        assert.equal(b.pending, 40)
    })

    it('reports what was dropped on demand', () => {
        const b = new WriteBudget(10)
        b.add(10)
        assert.equal(b.accepts(), false)
        b.drop(7)
        assert.equal(b.takeDropped(), 0)
        assert.equal(b.takeDropped(true), 7)
    })

    it('pending never goes negative', () => {
        const b = new WriteBudget(10)
        b.done(5)
        assert.equal(b.pending, 0)
    })
})

describe('rotation', () => {
    it('rotates when the next write would pass the limit', () => {
        assert.equal(shouldRotate(90, 10, 100), false)
        assert.equal(shouldRotate(90, 11, 100), true)
        assert.equal(shouldRotate(100, 1, 100), true)
    })

    it('never rotates an empty file, or without a limit', () => {
        assert.equal(shouldRotate(0, 1000, 100), false)
        assert.equal(shouldRotate(1e12, 1, 0), false)
        assert.equal(shouldRotate(1e12, 1, NaN), false)
    })

    it('megabytes from config', () => {
        assert.equal(megabytes(50, 1), 50 * 1024 * 1024)
        assert.equal(megabytes('50', 1), 1024 * 1024)
        assert.equal(megabytes(-5, 2), 2 * 1024 * 1024)
        assert.equal(megabytes(0, 2), 0)
    })
})

describe('retention', () => {
    const day = 24 * 3600 * 1000
    const now = 100 * day
    const files = [
        { name: 'old.log', size: 100, modifiedAt: now - 40 * day },
        { name: 'mid.cast', size: 100, modifiedAt: now - 10 * day },
        { name: 'new.log', size: 100, modifiedAt: now - day },
        { name: 'active.log', size: 100, modifiedAt: now - 50 * day },
        { name: 'notes.txt', size: 10000, modifiedAt: 0 },
        { name: '.log', size: 10000, modifiedAt: 0 },
    ]
    const inUse = new Set(['active.log'])

    it('deletes nothing unless asked', () => {
        assert.deepEqual(planRetention(files, { now, retentionDays: 0, maxTotalBytes: 0, inUse }), [])
    })

    it('deletes logs older than the retention time, never other files or files in use', () => {
        assert.deepEqual(planRetention(files, { now, retentionDays: 30, maxTotalBytes: 0, inUse }), ['old.log'])
        assert.deepEqual(planRetention(files, { now, retentionDays: 5, maxTotalBytes: 0, inUse }), ['old.log', 'mid.cast'])
    })

    it('deletes the oldest logs until the total fits', () => {
        assert.deepEqual(planRetention(files, { now, retentionDays: 0, maxTotalBytes: 400, inUse }), [])
        assert.deepEqual(planRetention(files, { now, retentionDays: 0, maxTotalBytes: 250, inUse }), ['old.log', 'mid.cast'])
        // The file in use counts towards the total but stays
        assert.deepEqual(planRetention(files, { now, retentionDays: 0, maxTotalBytes: 1, inUse }), ['old.log', 'mid.cast', 'new.log'])
    })

    it('both limits together', () => {
        assert.deepEqual(planRetention(files, { now, retentionDays: 30, maxTotalBytes: 200, inUse }), ['old.log', 'mid.cast'])
    })

    it('knows a log file by its extension', () => {
        assert.equal(isLogFileName('a.log'), true)
        assert.equal(isLogFileName('a.part2.CAST'), true)
        assert.equal(isLogFileName('a.log.txt'), false)
        assert.equal(isLogFileName('log'), false)
    })
})

describe('own log files', () => {
    it('knows a text log by its first line', () => {
        assert.equal(isOwnLogHead('a.log', '[session log] web, started 2026-12-20 09:05:07.000, output only\nls\n'), true)
        assert.equal(isOwnLogHead('a.LOG', '[session log] x'), true)
        assert.equal(isOwnLogHead('nginx.log', '10.0.0.1 - - [20/Dec/2026] "GET / HTTP/1.1" 200\n'), false)
        assert.equal(isOwnLogHead('a.log', ' [session log] x'), false)
        assert.equal(isOwnLogHead('a.log', ''), false)
    })

    it('knows a cast file by the mark in its header', () => {
        const own = encodeCastHeader({ width: 80, height: 24, startedAt: 0, title: '\u0001'.repeat(300) })
        assert.equal(isOwnLogHead('a.cast', own + '[0,"o","x"]\n'), true)
        assert.equal(isOwnLogHead('a.part2.cast', own), true)
        // Someone else's recording, made with asciinema
        assert.equal(isOwnLogHead('demo.cast', '{"version": 2, "width": 80, "height": 24, "env": {"SHELL": "/bin/zsh", "TERM": "xterm"}}\n[0,"o","x"]\n'), false)
        assert.equal(isOwnLogHead('a.cast', '{"version":3,"env":{"TABBY_SESSION_LOG":"1"}}\n'), false)
        assert.equal(isOwnLogHead('a.cast', own.trimEnd()), false)
        assert.equal(isOwnLogHead('a.cast', 'not json\n'), false)
        assert.equal(isOwnLogHead('a.cast', 'null\n'), false)
        assert.equal(isOwnLogHead('a.txt', '[session log] x'), false)
    })
})

describe('local echo', () => {
    it('plain shells and SSH do not echo typed input themselves', () => {
        assert.equal(echoesTypedInput({ type: 'local' }), false)
        assert.equal(echoesTypedInput({ type: 'ssh', inputMode: undefined, forceEcho: undefined }), false)
        assert.equal(echoesTypedInput({ type: 'serial', inputMode: null, forceEcho: false }), false)
        assert.equal(echoesTypedInput({}), false)
    })

    it('local echo and the readline modes do', () => {
        assert.equal(echoesTypedInput({ type: 'serial', inputMode: 'local-echo' }), true)
        assert.equal(echoesTypedInput({ type: 'serial', inputMode: 'readline' }), true)
        assert.equal(echoesTypedInput({ type: 'serial', inputMode: 'readline-hex' }), true)
        assert.equal(echoesTypedInput({ type: 'socket', inputMode: null, forceEcho: true }), true)
    })

    it('telnet always counts: the server can switch echo on at any time', () => {
        assert.equal(echoesTypedInput({ type: 'telnet', inputMode: null, forceEcho: false }), true)
    })

    it('odd values do not count as echo', () => {
        assert.equal(echoesTypedInput({ type: 5, inputMode: {}, forceEcho: 'yes' }), false)
    })
})

describe('auto-record rules', () => {
    it('only rules confirmed on this computer act', () => {
        const rules = [{ type: 'name', value: 'prod-*' }, { type: 'host', value: '*' }]
        assert.deepEqual(confirmedRules(rules, []), [])
        assert.deepEqual(confirmedRules(rules, undefined), [])
        assert.deepEqual(confirmedRules(rules, 'name:prod-*'), [])
        assert.deepEqual(confirmedRules(rules, ['name:prod-*', 7, null]), [{ type: 'name', value: 'prod-*' }])
        // A synced config changed the rule: the old confirmation does not cover it
        assert.deepEqual(confirmedRules([{ type: 'name', value: '*' }], ['name:prod-*']), [])
        assert.equal(ruleKey({ type: 'host', value: 'a:b' }), 'host:a:b')
        assert.equal(matchesAnyRule(confirmedRules(rules, []), { name: 'prod-1', host: 'h' }), false)
        assert.equal(matchesAnyRule(confirmedRules(rules, ['name:prod-*']), { name: 'prod-1', host: 'h' }), true)
    })

    it('glob', () => {
        assert.equal(globMatch('prod-*', 'prod-web-01'), true)
        assert.equal(globMatch('PROD-*', 'prod-web'), true)
        assert.equal(globMatch('prod-*', 'preprod-web'), false)
        assert.equal(globMatch('*.example.com', 'db.example.com'), true)
        assert.equal(globMatch('*.example.com', 'example.com'), false)
        assert.equal(globMatch('web-0?', 'web-01'), true)
        assert.equal(globMatch('web-0?', 'web-011'), false)
        assert.equal(globMatch('*', ''), true)
        assert.equal(globMatch('', ''), true)
        assert.equal(globMatch('', 'a'), false)
        assert.equal(globMatch('a*b*c', 'aXXbYYc'), true)
        assert.equal(globMatch('a*b*c', 'aXXbYY'), false)
        // Regular expression characters are literal
        assert.equal(globMatch('a.b', 'aXb'), false)
        assert.equal(globMatch('(a+)+$', 'aaaa'), false)
        assert.equal(globMatch('10.0.0.*', '10.0.0.15'), true)
    })

    it('glob stays fast on a hostile pattern', () => {
        const started = Date.now()
        assert.equal(globMatch('*a'.repeat(100) + 'b', 'a'.repeat(1000)), false)
        assert.ok(Date.now() - started < 500)
    })

    it('matches by profile, group, name and host', () => {
        const subject = { profileId: 'ssh:custom:prod:1', groupId: 'g1', groupName: 'Production', name: 'Prod DB', host: 'db1.prod.example.com' }
        assert.equal(matchesAnyRule([{ type: 'profile', value: 'ssh:custom:prod:1' }], subject), true)
        assert.equal(matchesAnyRule([{ type: 'profile', value: 'ssh:custom:prod:*' }], subject), false)
        assert.equal(matchesAnyRule([{ type: 'group', value: 'g1' }], subject), true)
        assert.equal(matchesAnyRule([{ type: 'group', value: 'production' }], subject), true)
        assert.equal(matchesAnyRule([{ type: 'group', value: 'prod*' }], subject), false)
        assert.equal(matchesAnyRule([{ type: 'name', value: 'prod *' }], subject), true)
        assert.equal(matchesAnyRule([{ type: 'host', value: '*.prod.example.com' }], subject), true)
        assert.equal(matchesAnyRule([{ type: 'host', value: '*.staging.example.com' }, { type: 'name', value: 'x' }], subject), false)
    })

    it('no rules, no recording', () => {
        assert.equal(matchesAnyRule([], { name: 'x' }), false)
        assert.equal(matchesAnyRule(undefined, { name: 'x' }), false)
        assert.equal(matchesAnyRule([{ type: 'host', value: '*' }], { name: 'local shell' }), false)
        assert.equal(matchesAnyRule([{ type: 'profile', value: '' }], {}), false)
    })

    it('ignores malformed rules', () => {
        assert.deepEqual(normalizeRules([null, 5, { type: 'nope', value: 'x' }, { type: 'name' }, { type: 'name', value: '  ' }, { type: 'name', value: ' a* ' }, { type: 'host', value: 'x'.repeat(300) }]), [{ type: 'name', value: 'a*' }])
        assert.deepEqual(normalizeRules('name'), [])
        assert.equal(normalizeRules(Array.from({ length: 500 }, () => ({ type: 'name', value: 'a' }))).length, 200)
    })
})
