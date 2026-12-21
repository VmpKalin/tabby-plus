import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { allContainerIds, childPath, copyText, idsToDepth, jsonRows, nodeId, parseJsonDocument, parseJsonLines, scanJson, valueAt } from '../src/model/json'
import { fileTitle, looksLikeDiff, parseDiff, sideBySide } from '../src/model/diff'
import { MAX_COLUMNS, compareCells, filterRows, numericValue, parseAlignedTable, parseAnyTable, parseCsv, parsePipeTable, sortRows } from '../src/model/table'
import { splitHttp } from '../src/model/http'
import { PAGE_ROWS, pageDiff, tablePageRows } from '../src/model/view'
import { hasTimestamp, logLevel } from '../src/model/log'

// JSON

test('scanJson: complete, prefix and invalid', () => {
    assert.deepEqual(scanJson('{"a": [1, 2.5e3, true, null, "x\\u00e9"]}'), { valid: true, complete: true, errorAt: -1 })
    assert.deepEqual(scanJson('{"a": [1, 2'), { valid: true, complete: false, errorAt: -1 })
    assert.deepEqual(scanJson('{"a": "unterminated'), { valid: true, complete: false, errorAt: -1 })
    assert.deepEqual(scanJson('[tr'), { valid: true, complete: false, errorAt: -1 })
    assert.equal(scanJson('{"a" 1}').errorAt, 5)
    assert.equal(scanJson('{"a": 1,}').errorAt, 8)
    assert.equal(scanJson('[01]').valid, false)
    assert.equal(scanJson('{"a": 1} x').errorAt, 9)
    assert.equal(scanJson("{'a': 1}").valid, false)
    assert.equal(scanJson('"\\x"').valid, false)
    assert.equal(scanJson('42').complete, true)
    // Deep nesting does not recurse
    assert.equal(scanJson('['.repeat(100000) + ']'.repeat(100000)).complete, true)
})

test('parseJsonDocument: one document, JSON lines, and the position of an error', () => {
    assert.deepEqual(parseJsonDocument('{"a":1}'), { kind: 'single', value: { a: 1 } })
    const lines = parseJsonDocument('{"a":1}\n\n[2]\n{"b":3}\n')
    assert.equal(lines.kind, 'lines')
    assert.deepEqual(lines.kind === 'lines' && lines.values.map(x => x.line), [1, 3, 4])
    const error = parseJsonDocument('{\n  "a": 1,\n  "b": oops\n}')
    assert.equal(error.kind, 'error')
    assert.deepEqual(error.kind === 'error' && [error.line, error.column], [3, 8])
    const early = parseJsonDocument('{"a": [1, 2')
    assert.equal(early.kind === 'error' && early.message, 'The JSON ends too early')
})

test('JSON lines need two or more object/array lines and nothing else', () => {
    assert.equal(parseJsonLines('{"a":1}'), null)
    assert.equal(parseJsonLines('{"a":1}\nplain text\n{"b":2}'), null)
    assert.equal(parseJsonLines('1\n2\n3'), null, 'numbers are not JSON lines')
    assert.equal(parseJsonLines('{"a":1}\n{"b":2}')?.length, 2)
})

test('the JSON tree: rows, expansion, sorting, paths, paging', () => {
    const doc = { b: 1, a: { 'x y': [true, null], c: 'text' }, list: [] }
    const roots = [doc]
    const collapsed = jsonRows(roots, { expanded: new Set(), sortKeys: false })
    assert.deepEqual(collapsed.map(x => [x.path, x.text, x.expandable]), [['$', '{3 keys}', true]])

    const firstLevel = jsonRows(roots, { expanded: idsToDepth(roots, 1), sortKeys: false })
    assert.deepEqual(firstLevel.map(x => x.key), [null, 'b', 'a', 'list'])
    const sorted = jsonRows(roots, { expanded: idsToDepth(roots, 1), sortKeys: true })
    assert.deepEqual(sorted.map(x => x.key), [null, 'a', 'b', 'list'])
    assert.equal(sorted[3].expandable, false, 'an empty array has nothing to open')

    const all = jsonRows(roots, { expanded: allContainerIds(roots), sortKeys: false })
    assert.deepEqual(all.map(x => `${'  '.repeat(x.depth)}${x.path}=${x.text}`), [
        '$={3 keys}',
        '  $.b=1',
        '  $.a={2 keys}',
        '    $.a["x y"]=[2 items]',
        '      $.a["x y"][0]=true',
        '      $.a["x y"][1]=null',
        '    $.a.c="text"',
        '  $.list=[0 items]',
    ])
    assert.deepEqual(valueAt(doc, '$.a["x y"][0]'), true)
    assert.deepEqual(valueAt(doc, '$.a'), doc.a)
    assert.equal(valueAt(doc, '$.nope'), undefined)
    assert.equal(valueAt(doc, '$.a.c.length'), undefined, 'no properties of primitives')
    assert.equal(valueAt({}, '$.__proto__'), undefined, 'only own properties')
    assert.equal(childPath('$', '__proto__'), '$.__proto__')
    assert.equal(childPath('$', 'a"b'), '$["a\\"b"]')
    assert.equal(copyText('x\ny'), 'x\ny')
    assert.equal(copyText({ a: 1 }), '{\n  "a": 1\n}')
    // Control characters are shown escaped, never raw
    assert.equal(jsonRows(['\x1b[31mred'], { expanded: new Set(), sortKeys: false })[0].text, '"\\u001b[31mred"')

    const big = Array.from({ length: 1200 }, (_, i) => i)
    const paged = jsonRows([big], { expanded: new Set([nodeId(0, '$')]), sortKeys: false })
    assert.equal(paged.length, 1 + 500 + 1)
    assert.equal(paged[paged.length - 1].more, 700)
    const more = jsonRows([big], { expanded: new Set([nodeId(0, '$')]), sortKeys: false, shownChildren: new Map([[nodeId(0, '$'), 1000]]) })
    assert.equal(more[more.length - 1].more, 200)
    assert.equal(jsonRows([big], { expanded: new Set([nodeId(0, '$')]), sortKeys: false, maxRows: 10 }).length, 10)

    const linesRoots = [{ a: 1 }, { a: 2 }]
    const both = jsonRows(linesRoots, { expanded: idsToDepth(linesRoots, 1), sortKeys: false })
    assert.deepEqual(both.map(x => x.id), ['0|$', '0|$.a', '1|$', '1|$.a'])
})

test('deep JSON does not overflow the stack', () => {
    let deep: unknown = 1
    for (let i = 0; i < 20000; i++) {
        deep = [deep]
    }
    const ids = allContainerIds([deep])
    assert.ok(ids.size > 1000 && ids.size < 20000, 'the ids of a deep document are limited by their total length')
    assert.equal(copyText(JSON.parse('['.repeat(200000) + ']'.repeat(200000))), null, 'too deep to copy, but no exception')
    assert.ok(jsonRows([deep], { expanded: ids, sortKeys: false, maxRows: 50 }).length === 50)
})

// Diff

const MULTI = `commit 0123456789abcdef
Author: Someone <s@example.com>

    Change things

diff --git a/src/a.ts b/src/a.ts
index 1234567..89abcde 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,5 @@ function x
 one
-two
-three
+TWO
+THREE
+four
 end
diff --git a/old name.txt b/new name.txt
similarity index 90%
rename from old name.txt
rename to new name.txt
--- a/old name.txt
+++ b/new name.txt
@@ -1 +1 @@
--- not a header
+++ not a header either
diff --git a/img.png b/img.png
index 1111111..2222222 100644
Binary files a/img.png and b/img.png differ
diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
\\ No newline at end of file
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 4444444..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
`

test('parseDiff: several files, renames, binary, new and deleted files, no newline at end', () => {
    const diff = parseDiff(MULTI)
    assert.equal(diff.items[0].kind, 'text')
    assert.deepEqual(diff.files.map(x => [fileTitle(x), x.status, x.binary, x.additions, x.deletions]), [
        ['src/a.ts', 'modified', false, 3, 2],
        ['old name.txt → new name.txt', 'renamed', false, 1, 1],
        ['img.png', 'modified', true, 0, 0],
        ['new.txt', 'added', false, 2, 0],
        ['gone.txt', 'deleted', false, 0, 1],
    ])
    const renamed = diff.files[1].hunks[0].lines
    assert.deepEqual(renamed.map(x => [x.kind, x.text]), [['del', '-- not a header'], ['add', '++ not a header either']], 'counted lines are content, even when they look like headers')
    const added = diff.files[3].hunks[0].lines
    assert.equal(added[1].noNewline, true)
    assert.deepEqual(added.map(x => x.newNumber), [1, 2])

    const rows = sideBySide(diff.files[0])
    assert.equal(rows[0].hunk, '@@ -1,4 +1,5 @@ function x')
    assert.deepEqual(rows.slice(1).map(x => [x.left?.number ?? null, x.left?.text ?? null, x.right?.number ?? null, x.right?.text ?? null]), [
        [1, 'one', 1, 'one'],
        [2, 'two', 2, 'TWO'],
        [3, 'three', 3, 'THREE'],
        [null, null, 4, 'four'],
        [4, 'end', 5, 'end'],
    ])
})

test('parseDiff: plain diff -u with timestamps, and detection', () => {
    const diff = parseDiff('--- a.txt\t2024-01-01 10:00:00\n+++ b.txt\t2024-01-02 10:00:00\n@@ -1,2 +1,2 @@\n-x\n+y\n z\n')
    assert.deepEqual(diff.files.map(x => [x.oldPath, x.newPath, x.additions, x.deletions]), [['a.txt', 'b.txt', 1, 1]])
    assert.equal(looksLikeDiff(MULTI.split('\n')), true)
    assert.equal(looksLikeDiff(['--- a', '+++ b', 'no hunk']), false)
    assert.equal(looksLikeDiff(['- item', '+ item', '--- separator']), false)
    assert.equal(parseDiff('').files.length, 0)
})

// Tables

test('pipe and box tables: psql, mysql, Markdown, box drawing', () => {
    const psql = parsePipeTable(' id | name\n----+------\n  1 | a\n  2 | b\n(2 rows)'.split('\n'))
    assert.deepEqual([psql?.columns, psql?.rows, psql?.hasHeader], [['id', 'name'], [['1', 'a'], ['2', 'b']], true])
    const mysql = parsePipeTable('+----+------+\n| id | name |\n+----+------+\n|  1 | a    |\n+----+------+'.split('\n'))
    assert.deepEqual([mysql?.columns, mysql?.rows], [['id', 'name'], [['1', 'a']]])
    const md = parsePipeTable('| a | b |\n|:--|--:|\n| 1 | 2 |'.split('\n'))
    assert.deepEqual([md?.columns, md?.rows], [['a', 'b'], [['1', '2']]])
    const box = parsePipeTable('╭────┬──────╮\n│ id │ name │\n├────┼──────┤\n│ 1  │ a    │\n╰────┴──────╯'.split('\n'))
    assert.deepEqual([box?.columns, box?.rows], [['id', 'name'], [['1', 'a']]])
    assert.equal(parsePipeTable('* abc\n| * def\n|/\n* ghi'.split('\n')), null, 'git log --graph is not a table')
    assert.equal(parsePipeTable('a | b\nc | d'.split('\n')), null, 'no separator line')
})

test('aligned tables: kubectl, docker, ps; not ls', () => {
    const kubectl = parseAlignedTable('NAME     READY   STATUS    RESTARTS   AGE\nweb-1    1/1     Running   0          5d\nweb-2    0/1     Pending   12         3m'.split('\n'))
    assert.deepEqual(kubectl?.columns, ['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE'])
    assert.deepEqual(kubectl?.rows[1], ['web-2', '0/1', 'Pending', '12', '3m'])
    const docker = parseAlignedTable([
        'CONTAINER ID   IMAGE   COMMAND   CREATED       STATUS       PORTS   NAMES',
        'abc123        nginx   "nginx"   2 hours ago   Up 2 hours           web',
        'def456        redis   "redis"   3 days ago    Up 3 days    6379    cache',
    ], { trusted: true })
    assert.deepEqual(docker?.columns, ['CONTAINER ID', 'IMAGE', 'COMMAND', 'CREATED', 'STATUS', 'PORTS', 'NAMES'])
    assert.deepEqual(docker?.rows[0], ['abc123', 'nginx', '"nginx"', '2 hours ago', 'Up 2 hours', '', 'web'])
    const ps = parseAlignedTable([
        'USER               PID  %CPU COMMAND',
        'artur            12345   0.0 /usr/bin/foo --bar',
        'root               101   1.5 /sbin/launchd',
    ])
    assert.deepEqual(ps?.rows.map(x => x[1]), ['12345', '101'], 'right-aligned numbers')
    assert.deepEqual(ps?.rows[0][3], '/usr/bin/foo --bar', 'the last column keeps its spaces')
    assert.equal(parseAlignedTable(['total 8', '-rw-r--r-- 1 a staff 1 Dec 1 a', '-rw-r--r-- 1 a staff 1 Dec 1 b']), null)
    assert.equal(parseAlignedTable(['Applications  Desktop  Documents', 'Library       Movies   Music', 'Public        Sites    Zebra']), null)
})

test('CSV and TSV', () => {
    const csv = parseCsv('name,"note, with comma",n\nAlice,"say ""hi""",3\nBob,,4\n')
    assert.deepEqual([csv?.format, csv?.columns, csv?.rows], ['csv', ['name', 'note, with comma', 'n'], [['Alice', 'say "hi"', '3'], ['Bob', '', '4']]])
    assert.equal(parseCsv('a\tb\n1\t2\n')?.format, 'tsv')
    assert.equal(parseCsv('just words\nno delimiters'), null)
    assert.equal(parseAnyTable('a,b\n1,2', 'csv')?.format, 'csv')
    assert.equal(parseAnyTable('NAME  AGE\nx     1')?.format, 'aligned')
})

test('sorting is numeric where it can be, filtering ignores case', () => {
    assert.equal(numericValue('1,234'), 1234)
    assert.equal(numericValue('12%'), 12)
    assert.equal(numericValue('3.5G'), 3.5e9)
    assert.equal(numericValue('512Mi'), 512 * 1024 ** 2)
    assert.equal(numericValue('13.3kB'), 13300)
    assert.equal(numericValue('3m'), 180, 'an age')
    assert.equal(numericValue('2d3h'), 2 * 86400 + 3 * 3600)
    assert.equal(numericValue('12M'), 12e6, 'a size')
    assert.equal(numericValue('web-1'), null)
    assert.equal(numericValue(''), null)
    const rows = [['a', '10'], ['b', '9'], ['c', ''], ['d', '100'], ['e', 'n/a']]
    assert.deepEqual(sortRows(rows, 1, false).map(x => x[0]), ['b', 'a', 'd', 'e', 'c'])
    assert.deepEqual(sortRows(rows, 1, true).map(x => x[0]), ['e', 'd', 'a', 'b', 'c'], 'empty cells last both ways')
    assert.deepEqual(sortRows([['pod-10'], ['pod-9'], ['Pod-1']], 0, false).map(x => x[0]), ['Pod-1', 'pod-9', 'pod-10'])
    assert.ok(compareCells('2', 'x') < 0)
    assert.deepEqual(filterRows(rows, 'D'), [['d', '100']])
    assert.equal(filterRows(rows, '  ').length, 5)
})

// HTTP

test('splitHttp: curl -i, redirects, curl -v, wget -S', () => {
    const one = splitHttp('HTTP/2 200 \nContent-Type: application/json; charset=utf-8\nX-Id: 1\n\n{"a":1}\n')
    assert.equal(one.length, 1)
    assert.deepEqual([one[0].status, one[0].headers.length, one[0].body, one[0].bodyKind], [200, 2, '{"a":1}', 'json'])

    const chain = splitHttp('HTTP/1.1 301 Moved Permanently\nLocation: https://x/\n\nHTTP/1.1 200 OK\nContent-Type: text/markdown\n\n# Hi\n')
    assert.deepEqual(chain.map(x => [x.status, x.bodyKind, x.body]), [[301, 'text', ''], [200, 'markdown', '# Hi']])

    const verbose = splitHttp('* Trying 1.2.3.4:443...\n> GET / HTTP/1.1\n> Host: x\n>\n< HTTP/1.1 200 OK\n< Content-Type: text/html\n<\n{ [5 bytes data]\n<html><script>alert(1)</script></html>\n* Connection #0 left intact')
    assert.deepEqual(verbose.map(x => [x.status, x.headers.map(h => h.name), x.body, x.bodyKind]), [[200, ['Content-Type'], '<html><script>alert(1)</script></html>', 'text']])

    const wget = splitHttp('--2024-01-01--  https://x/\nResolving x... 1.2.3.4\n  HTTP/1.1 200 OK\n  Content-Type: text/plain\n  Content-Length: 3\nLength: 3 [text/plain]\nSaving to: ‘index.html’')
    assert.deepEqual(wget.map(x => [x.status, x.headers.length]), [[200, 2]])

    assert.deepEqual(splitHttp('HTTP/1.1 is a protocol\nno headers'), [])
    assert.deepEqual(splitHttp(''), [])
})

// Log

test('log levels and timestamps', () => {
    assert.equal(logLevel('2024-01-01T10:00:00Z INFO started'), 'info')
    assert.equal(logLevel('[WARN] disk almost full'), 'warn')
    assert.equal(logLevel('[warning] lower case in brackets'), 'warn')
    assert.equal(logLevel('time=1 level=error msg=x'), 'error')
    assert.equal(logLevel('{"level":"debug","msg":"x"}'), 'debug')
    assert.equal(logLevel('E1221 10:00:00.000000 1 main.go:1] boom'), 'error')
    assert.equal(logLevel('web-1  | 10:00:00 FATAL out of memory'), 'fatal')
    assert.equal(logLevel('src/x.ts:1:1 - error TS1: nope'), null, 'compiler output is not a log line')
    assert.equal(logLevel('ERRORS were found'), null)
    assert.equal(hasTimestamp('Dec 21 10:00:00 host sshd[1]: x'), true)
    assert.equal(hasTimestamp('127.0.0.1 - - [10/Oct/2000:13:55:36 -0700] "GET / HTTP/1.0" 200'), true)
    assert.equal(hasTimestamp('10:00:00.123 ready'), true)
    assert.equal(hasTimestamp('version 10:00'), false)
})

const verbose = (type: string, body: string, tail = '\n* Connection #0 to host x left intact') =>
    splitHttp(`* Connected to x\n> GET / HTTP/1.1\n> Host: x\n>\n* Request completely sent off\n< HTTP/1.1 200 OK\n< Content-Type: ${type}\n< \n{ [12 bytes data]\n${body}${tail}`)

test('curl -v: the body keeps every line of its own', () => {
    for (const body of ['{"ok":true}', '{\n  "a": [\n    1\n  ]\n}', '[\n{\n}\n]']) {
        assert.equal(verbose('application/json', body)[0].body, body)
        assert.deepEqual(JSON.parse(verbose('application/json', body, '* Connection #0 to host x left intact')[0].body), JSON.parse(body), 'message glued to the body')
        assert.equal(verbose('application/json', body, '\n} [5 bytes data]\n* some new message')[0].body, body)
    }
    const markdown = '* first\n* second\n\n> a quote\n\n{ brace }\n\n* last'
    assert.equal(verbose('text/markdown', markdown)[0].body, markdown)
    assert.equal(verbose('text/markdown', 'text\n\n> closing quote')[0].body, 'text\n\n> closing quote')
    // Not verbose: nothing at all is taken out
    assert.equal(splitHttp(`HTTP/1.1 200 OK\nA: b\n\n${markdown}`)[0].body, markdown)
    const redirect = splitHttp('> GET /a HTTP/1.1\n>\n< HTTP/1.1 301 Moved\n< Content-Type: text/plain\n< \nmoved\n* Ignoring the response-body\n* Issue another request to this URL\n> GET /b HTTP/1.1\n> Host: x\n> \n* Request completely sent off\n< HTTP/1.1 200 OK\n< Content-Type: text/plain\n< \ndone\n* Connection #0 to host x left intact')
    assert.deepEqual(redirect.map(x => [x.status, x.body]), [[301, 'moved'], [200, 'done']])
})

test('wide tables: columns are capped and pages count cells', () => {
    const wide = Array.from({ length: 1000 }, (_, r) => Array.from({ length: 1000 }, (__, c) => `${r}-${c}`).join(',')).join('\n')
    const csv = parseCsv(wide)
    assert.deepEqual([csv?.columns.length, csv?.rows[0].length, csv?.totalColumns, csv?.rows.length], [MAX_COLUMNS, MAX_COLUMNS, 1000, 999])
    assert.equal(tablePageRows(MAX_COLUMNS) * MAX_COLUMNS, 10000)
    assert.equal(tablePageRows(3), PAGE_ROWS)
    const pipe = parsePipeTable([`${'a|'.repeat(300)}a`, '---|---', `${'1|'.repeat(300)}1`])
    assert.deepEqual([pipe?.columns.length, pipe?.rows[0].length, pipe?.totalColumns], [MAX_COLUMNS, MAX_COLUMNS, 301])
    // Many header words over many short rows must not cost columns times rows
    const started = Date.now()
    const aligned = parseAlignedTable(['NAME '.repeat(800), ...Array.from({ length: 50000 }, () => 'x    y')], { trusted: true })
    assert.ok((aligned?.columns.length ?? 0) <= MAX_COLUMNS)
    assert.ok(Date.now() - started < 5000)
})

test('TSV as the terminal shows it: tabs have become spaces', () => {
    const shown = 'id      name    note\n1       Alice   a, b\n2       Bob     c, d'
    assert.deepEqual(parseAnyTable(shown, 'tsv')?.rows, [['1', 'Alice', 'a, b'], ['2', 'Bob', 'c, d']])
    assert.equal(parseAnyTable('a\tb\n1\t2', 'tsv')?.format, 'tsv')
})

test('pages of a diff: files and header lines count, not only rows', () => {
    const modeOnly = Array.from({ length: 16000 }, () => ({ headers: 2, rows: 0, collapsed: false }))
    const page = pageDiff(modeOnly, 2000)
    assert.equal(page.items, 667)
    assert.equal(page.hidden, 16000 * 3 - 2000)
    assert.equal(pageDiff(modeOnly.map(x => ({ ...x, collapsed: true })), 2000).items, 2000, 'folded files cost a line too')
    assert.deepEqual(pageDiff([{ headers: 1, rows: 5, collapsed: false }, { headers: 0, rows: 9, collapsed: false }], 10), {
        items: 2, limits: [{ headers: 1, rows: 5 }, { headers: 0, rows: 2 }], hidden: 7,
    })
    assert.deepEqual(pageDiff([], 10), { items: 0, limits: [], hidden: 0 })
})
