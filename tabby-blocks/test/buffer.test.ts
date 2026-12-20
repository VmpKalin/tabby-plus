import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { BufferLike, blockAtLine, jumpTarget, readRange } from '../src/model/buffer'

/** Rows of a fake buffer; a leading `+` marks a row that xterm wrapped from the one above */
function buffer (rows: string[], columns = 10): BufferLike {
    const lines = rows.map(row => {
        const isWrapped = row.startsWith('+')
        const cells = (isWrapped ? row.substring(1) : row).padEnd(columns, ' ')
        return {
            isWrapped,
            translateToString: (trimRight = false, start = 0, end = cells.length) => {
                const text = cells.substring(start, end)
                return trimRight ? text.replace(/\s+$/, '') : text
            },
        }
    })
    return { length: lines.length, getLine: y => lines[y] }
}

const read = (rows: string[], start: [number, number], end: [number, number], maxLines = 1000, maxChars = 100000) =>
    readRange(buffer(rows), { line: start[0], column: start[1] }, { line: end[0], column: end[1] }, maxLines, maxChars)

test('command line between the end of the prompt and the cursor', () => {
    const rows = ['$ make all', 'building', '$ ']
    assert.deepEqual(read(rows, [0, 2], [1, 0]), { text: 'make all', truncated: false })
    // Cursor still on the command's own row
    assert.equal(read(rows, [0, 2], [0, 6]).text, 'make')
})

test('wrapped rows are one line again, real line breaks stay', () => {
    const rows = ['$ echo aaa', '+bbbbbbbb c', '+dd', '> second', 'out']
    assert.equal(read(rows, [0, 2], [4, 0]).text, 'echo aaabbbbbbbb cdd\n> second')
    // A space exactly at the wrap is kept
    assert.equal(read(['ab cd     ', '+ef'], [0, 0], [2, 0]).text, 'ab cd     ef')
})

test('output: whole rows, trailing blank rows dropped, partial last row', () => {
    const rows = ['$ ls', 'a.txt', 'b.txt', '', '', '$ ']
    assert.equal(read(rows, [1, 0], [5, 0]).text, 'a.txt\nb.txt')
    assert.equal(read(['$ printf x', 'x$ '], [1, 0], [1, 1]).text, 'x', 'output without a final newline')
    assert.equal(read(rows, [1, 0], [1, 0]).text, '', 'no output')
})

test('positions outside the buffer are tolerated', () => {
    const rows = ['one', 'two']
    assert.equal(read(rows, [-5, 0], [99, 3]).text, 'one\ntwo')
    assert.equal(read(rows, [5, 0], [9, 0]).text, '')
    assert.equal(read(rows, [1, 0], [0, 0]).text, '')
    assert.equal(read([], [0, 0], [3, 0]).text, '')
    assert.equal(read(rows, [0, -3], [1, 0]).text, 'one')
})

test('limits on rows and characters', () => {
    const rows = Array.from({ length: 100 }, (_, i) => `line ${i}`)
    const byRows = read(rows, [0, 0], [100, 0], 3)
    assert.deepEqual(byRows, { text: 'line 0\nline 1\nline 2', truncated: true })
    const byChars = read(rows, [0, 0], [100, 0], 1000, 20)
    assert.equal(byChars.truncated, true)
    assert.ok(byChars.text.length <= 20)
    assert.equal(read(rows, [0, 0], [3, 0], 3).truncated, false)
})

test('jumping between prompts', () => {
    const lines = [10, 20, 30]
    assert.equal(jumpTarget(lines, 25, 'previous'), 1)
    assert.equal(jumpTarget(lines, 20, 'previous'), 0)
    assert.equal(jumpTarget(lines, 10, 'previous'), -1)
    assert.equal(jumpTarget(lines, Infinity, 'previous'), 2)
    assert.equal(jumpTarget(lines, 5, 'next'), 0)
    assert.equal(jumpTarget(lines, 20, 'next'), 2)
    assert.equal(jumpTarget(lines, 30, 'next'), -1)
    assert.equal(jumpTarget([], 3, 'next'), -1)
    assert.equal(jumpTarget([], 3, 'previous'), -1)
})

test('the block a line belongs to', () => {
    const lines = [10, 20, 30]
    assert.equal(blockAtLine(lines, 10), 0)
    assert.equal(blockAtLine(lines, 19), 0)
    assert.equal(blockAtLine(lines, 20), 1)
    assert.equal(blockAtLine(lines, 999), 2)
    assert.equal(blockAtLine(lines, 3), 0, 'above the first prompt: the first block')
    assert.equal(blockAtLine([], 3), -1)
})
