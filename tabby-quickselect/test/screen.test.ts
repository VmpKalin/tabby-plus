import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { joinRows, rowFromCells, segmentsOf } from '../src/model/screen.ts'
import { DEFAULT_LIMITS, Match, resolveOverlaps, scan, sortForLabels } from '../src/model/matcher.ts'
import { buildPatterns } from '../src/model/settings.ts'
import { ALL, cells, find, only, row, screen } from './helpers.ts'

describe('rowFromCells', () => {
    it('maps text to columns', () => {
        const r = row('ab c', 10)
        assert.equal(r.text, 'ab c')
        assert.deepEqual(r.cols, [0, 1, 2, 3])
        assert.deepEqual(r.widths, [1, 1, 1, 1])
    })

    it('skips the second cell of a wide character', () => {
        const r = row('日本x', 10)
        assert.equal(r.text, '日本x')
        assert.deepEqual(r.cols, [0, 2, 4])
        assert.deepEqual(r.widths, [2, 2, 1])
    })

    it('gives every UTF-16 unit of a cell the cell\'s column', () => {
        // An emoji outside the BMP and a letter with a combining accent
        const r = rowFromCells([{ chars: '😀', width: 2 }, { chars: '', width: 0 }, { chars: 'e\u0301', width: 1 }, { chars: 'x', width: 1 }], false)
        assert.equal(r.text, '😀e\u0301x')
        assert.deepEqual(r.cols, [0, 0, 2, 2, 3])
        assert.deepEqual(r.widths, [2, 2, 1, 1, 1])
    })

    it('reads unwritten cells inside the row as spaces and drops those at the end', () => {
        const r = rowFromCells([{ chars: 'a', width: 1 }, { chars: '', width: 1 }, { chars: 'b', width: 1 }, { chars: ' ', width: 1 }, { chars: '', width: 1 }], false)
        assert.equal(r.text, 'a b ')
        assert.deepEqual(r.cols, [0, 1, 2, 3])
        assert.equal(rowFromCells(cells('', 5), false).text, '')
    })
})

describe('joinRows', () => {
    it('joins wrapped rows and keeps the way back', () => {
        const lines = screen(['abcde', '\\fgh', 'next'], 5)
        assert.deepEqual(lines.map(x => x.text), ['abcdefgh', 'next'])
        assert.deepEqual(lines[0].rows, [0, 0, 0, 0, 0, 1, 1, 1])
        assert.deepEqual(lines[0].cols, [0, 1, 2, 3, 4, 0, 1, 2])
        assert.deepEqual(lines[1].rows, [2, 2, 2, 2])
    })

    it('starts a line at a wrapped first row', () => {
        assert.deepEqual(joinRows([row('tail', 5, true), row('x', 5)]).map(x => x.text), ['tail', 'x'])
    })

    it('numbers rows from the given first row', () => {
        const [line] = joinRows([row('abcde', 5), row('fg', 5, true)], -1)
        assert.deepEqual(line.rows, [-1, -1, -1, -1, -1, 0, 0])
    })

    it('joins without a gap when a wide character did not fit at the end of a row', () => {
        // 5 columns: "abcd" + an empty last cell, the wide character went to the next row
        const lines = joinRows([rowFromCells(cells('abcd', 5), false), rowFromCells(cells('日e', 5), true)])
        assert.equal(lines[0].text, 'abcd日e')
        assert.deepEqual(lines[0].cols, [0, 1, 2, 3, 0, 2])
    })
})

describe('segmentsOf', () => {
    const [line] = screen(['abcde', '\\fghij', '\\kl'], 5)

    it('gives one segment per row', () => {
        assert.deepEqual(segmentsOf(line, 3, 11, 3), [
            { row: 0, startCol: 3, endCol: 5 },
            { row: 1, startCol: 0, endCol: 5 },
            { row: 2, startCol: 0, endCol: 1 },
        ])
    })

    it('leaves out rows that are off screen', () => {
        assert.deepEqual(segmentsOf(line, 3, 11, 2), [{ row: 0, startCol: 3, endCol: 5 }, { row: 1, startCol: 0, endCol: 5 }])
        const [above] = joinRows([row('abcde', 5), row('fg', 5, true)], -1)
        assert.deepEqual(segmentsOf(above, 2, 7, 10), [{ row: 0, startCol: 0, endCol: 2 }])
        assert.deepEqual(segmentsOf(above, 0, 3, 10), [])
    })

    it('counts both cells of a wide character', () => {
        const [wide] = screen(['a日本b'], 10)
        assert.deepEqual(segmentsOf(wide, 1, 3, 1), [{ row: 0, startCol: 1, endCol: 5 }])
        assert.deepEqual(segmentsOf(wide, 3, 4, 1), [{ row: 0, startCol: 5, endCol: 6 }])
    })
})

describe('scan', () => {
    it('finds a URL broken across rows as one match', () => {
        const matches = find(['see https://example.com/a/ver', '\\y/long/path?x=1 end'], ALL, 29)
        assert.deepEqual(matches.map(x => x.text), ['https://example.com/a/very/long/path?x=1'])
        assert.deepEqual(matches[0].segments, [{ row: 0, startCol: 4, endCol: 29 }, { row: 1, startCol: 0, endCol: 15 }])
    })

    it('does not join rows that are not wrapped', () => {
        assert.deepEqual(find(['see https://example.com/a/ver', 'y/long/path?x=1 end'], only('url'), 29).map(x => x.text), ['https://example.com/a/ver'])
    })

    it('keeps the columns right after wide characters', () => {
        const [match] = find(['日本語 10.0.0.5 です'], ALL)
        assert.equal(match.text, '10.0.0.5')
        assert.deepEqual(match.segments, [{ row: 0, startCol: 7, endCol: 15 }])
    })

    it('labels the visible part of a match that starts above the screen', () => {
        const lines = joinRows([row('x https://example.com/abc', 25), row('def/ghi', 25, true), row('10.0.0.1', 25)], -1)
        const { matches } = scan(lines, ALL, 2)
        assert.deepEqual(matches.map(x => [x.text, x.segments]), [
            ['https://example.com/abcdef/ghi', [{ row: 0, startCol: 0, endCol: 7 }]],
            ['10.0.0.1', [{ row: 1, startCol: 0, endCol: 8 }]],
        ])
    })

    it('drops matches with no visible cell', () => {
        const lines = joinRows([row('10.0.0.1', 25), row('10.0.0.2', 25)], -1)
        assert.deepEqual(scan(lines, ALL, 1).matches.map(x => x.text), ['10.0.0.2'])
    })

    it('lets the longest of overlapping matches win', () => {
        const got = (text: string) => find(text, ALL).map(x => [x.patternId, x.text])
        assert.deepEqual(got('arn:aws:ec2:eu-west-1:123456789012:instance/i-0123456789abcdef0'), [['arn', 'arn:aws:ec2:eu-west-1:123456789012:instance/i-0123456789abcdef0']])
        assert.deepEqual(got('id 123e4567-e89b-12d3-a456-426614174000'), [['uuid', '123e4567-e89b-12d3-a456-426614174000']])
        assert.deepEqual(got('me@mail.example.com'), [['email', 'me@mail.example.com']])
        assert.deepEqual(got('http://10.0.0.5:8080/x'), [['url', 'http://10.0.0.5:8080/x']])
        assert.deepEqual(got('api-66b6c48dd5-4jw2x'), [['k8s', 'api-66b6c48dd5-4jw2x']])
        assert.deepEqual(got('/var/lib/docker/3f4e5d6c7b8a/x.log'), [['path', '/var/lib/docker/3f4e5d6c7b8a/x.log']])
        assert.deepEqual(got('C:\\src\\app\\main.ts'), [['win-path', 'C:\\src\\app\\main.ts']])
    })

    it('uses the first capture group of a custom pattern, and the whole match without one', () => {
        const { patterns, problems } = buildPatterns(Object.fromEntries(ALL.map(x => [x.id, false])), [
            { name: 'ticket', regex: 'ticket: ([A-Z]+-\\d+)' },
            { name: 'jira', regex: 'OPS-\\d+' },
            { name: 'off', regex: 'never', enabled: false },
        ])
        assert.deepEqual(problems, [])
        assert.deepEqual(find('ticket: ABC-12 and OPS-7', patterns).map(x => [x.patternId, x.text, x.segments[0].startCol]), [['custom:0', 'ABC-12', 8], ['custom:1', 'OPS-7', 19]])
    })

    it('prefers a custom pattern to a built-in one of the same length', () => {
        const { patterns } = buildPatterns({}, [{ name: 'mine', regex: '\\d+\\.\\d+\\.\\d+\\.\\d+' }])
        assert.deepEqual(find('10.0.0.5', patterns).map(x => x.patternId), ['custom:0'])
    })

    it('survives a pattern that matches nothing at all', () => {
        const pattern = { id: 'x', name: 'x', regexes: [/(?=a)/dg], priority: 1 }
        assert.deepEqual(scan(screen(['aaa']), [pattern], 1).matches, [])
    })

    it('caps the matches of one pattern, keeping the newest output', () => {
        const rows = Array.from({ length: 30 }, (_, i) => `10.0.${i}.1 10.0.${i}.2`)
        const result = scan(screen(rows), only('ipv4'), 30, { ...DEFAULT_LIMITS, maxMatchesPerPattern: 10 })
        assert.equal(result.matches.length, 10)
        assert.ok(result.partial)
        assert.ok(result.matches.every(x => x.segments[0].row >= 25))
    })

    it('caps the total', () => {
        const rows = Array.from({ length: 30 }, (_, i) => `10.0.${i}.1 /tmp/file${i}`)
        const result = scan(screen(rows), ALL, 30, { ...DEFAULT_LIMITS, maxMatches: 7 })
        assert.equal(result.matches.length, 7)
        assert.ok(result.partial)
        assert.ok(result.matches.every(x => x.segments[0].row >= 26))
    })

    it('cuts long lines, tighter for custom patterns', () => {
        const { patterns } = buildPatterns({}, [{ name: 'x', regex: 'needle' }])
        const text = 'needle 10.0.0.1 ' + ' '.repeat(100) + 'needle 10.0.0.2'
        const result = scan(joinRows([row(text, 200)]), patterns, 1, { ...DEFAULT_LIMITS, maxCustomLineLength: 50 })
        assert.deepEqual(result.matches.map(x => x.text).sort(), ['10.0.0.1', '10.0.0.2', 'needle'])
    })

    it('stops a slow custom pattern and names it', () => {
        const { patterns } = buildPatterns({}, [{ name: 'slow one', regex: 'x' }])
        let clock = 0
        const rows = Array.from({ length: 20 }, (_, i) => `x 10.0.0.${i}`)
        const result = scan(screen(rows), patterns, 20, { ...DEFAULT_LIMITS, customBudgetMs: 30, budgetMs: 1e9 }, () => clock += 10)
        assert.deepEqual(result.slow, ['slow one'])
        assert.ok(result.partial)
        assert.ok(result.matches.filter(x => x.patternId === 'custom:0').length < 20)
        assert.equal(result.matches.filter(x => x.patternId === 'ipv4').length, 20)
    })

    it('stops everything when the whole budget is spent', () => {
        let clock = 0
        const result = scan(screen(Array.from({ length: 50 }, (_, i) => `10.0.0.${i} /tmp/x${i}`)), ALL, 50, { ...DEFAULT_LIMITS, budgetMs: 100 }, () => clock += 10)
        assert.ok(result.partial)
        assert.ok(result.matches.length < 100)
    })
})

describe('resolveOverlaps', () => {
    const m = (patternId: string, start: number, end: number, priority: number, line = 0): Match =>
        ({ patternId, start, end, priority, line, text: `${patternId}${start}`, segments: [{ row: line, startCol: start, endCol: end }] })
    const ids = (matches: Match[]) => matches.map(x => `${x.patternId}@${x.start}`).sort()

    it('keeps the longest', () => {
        assert.deepEqual(ids(resolveOverlaps([m('a', 0, 5, 1), m('b', 3, 20, 9), m('c', 18, 25, 1)])), ['b@3'])
    })

    it('breaks ties by priority, then by position', () => {
        assert.deepEqual(ids(resolveOverlaps([m('a', 0, 5, 2), m('b', 0, 5, 1)])), ['b@0'])
        assert.deepEqual(ids(resolveOverlaps([m('a', 2, 7, 1), m('b', 0, 5, 1)])), ['b@0'])
    })

    it('keeps neighbours that only touch, and other lines', () => {
        assert.deepEqual(ids(resolveOverlaps([m('a', 0, 5, 1), m('b', 5, 9, 1), m('c', 0, 5, 1, 1)])), ['a@0', 'b@5', 'c@0'])
    })

    it('does not depend on the order of the input', () => {
        const list = [m('a', 0, 5, 2), m('b', 0, 5, 1), m('c', 4, 12, 5), m('d', 12, 14, 5), m('e', 13, 15, 5), m('f', 13, 15, 4)]
        const expected = ids(resolveOverlaps(list))
        for (let i = 0; i < 20; i++) {
            const shuffled = [...list].sort(() => Math.random() - 0.5)
            assert.deepEqual(ids(resolveOverlaps(shuffled)), expected)
        }
        assert.deepEqual(expected, ['c@4', 'f@13'])
    })
})

describe('sortForLabels', () => {
    it('goes bottom-up, left to right within a row', () => {
        const matches = find(['10.0.0.1 10.0.0.2', 'nothing', '10.0.0.3 10.0.0.4'], ALL)
        assert.deepEqual(sortForLabels(matches).map(x => x.text), ['10.0.0.3', '10.0.0.4', '10.0.0.1', '10.0.0.2'])
    })
})
