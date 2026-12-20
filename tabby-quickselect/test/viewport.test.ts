import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readViewport, viewportSignature } from '../src/viewport.ts'
import { scan } from '../src/model/matcher.ts'
import { joinRows, linesFromText } from '../src/model/screen.ts'
import { ALL, cells } from './helpers.ts'

/** The part of xterm's buffer API the plugin reads */
function terminal (lines: string[], options: { cols: number, rows: number, viewportY: number, type?: string }): any {
    const buffer = lines.map(text => {
        const wrapped = text.startsWith('\\')
        const row = cells(wrapped ? text.slice(1) : text, options.cols)
        return {
            isWrapped: wrapped,
            length: options.cols,
            getCell: (x: number) => row[x] ? { getChars: () => row[x].chars, getWidth: () => row[x].width } : undefined,
            translateToString: () => row.map(x => x.chars || (x.width ? ' ' : '')).join('').trimEnd(),
        }
    })
    return {
        cols: options.cols,
        rows: options.rows,
        buffer: {
            active: {
                type: options.type ?? 'normal',
                viewportY: options.viewportY,
                getLine: (y: number) => buffer[y],
                getNullCell: () => ({}),
            },
        },
    }
}

const found = (xterm: any) => {
    const viewport = readViewport(xterm)
    return scan(joinRows(viewport.rows, viewport.firstRow), ALL, viewport.visibleRows).matches.map(x => [x.text, x.segments])
}

describe('readViewport', () => {
    const lines = ['old 10.0.0.1', 'see https://example.', '\\com/abc/def', 'mid 10.0.0.2', 'tail /var/log/sys', '\\log']

    it('reads what is visible at the scroll position', () => {
        const xterm = terminal(lines, { cols: 20, rows: 2, viewportY: 3 })
        const viewport = readViewport(xterm)
        assert.equal(viewport.firstRow, 0)
        assert.equal(viewport.visibleRows, 2)
        assert.deepEqual(viewport.rows.map(x => x.text), ['mid 10.0.0.2', 'tail /var/log/sys', 'log'])
        assert.deepEqual(found(xterm), [
            ['10.0.0.2', [{ row: 0, startCol: 4, endCol: 12 }]],
            ['/var/log/syslog', [{ row: 1, startCol: 5, endCol: 17 }]],
        ])
    })

    it('completes a line that starts above the screen and labels its visible part', () => {
        const xterm = terminal(lines, { cols: 20, rows: 2, viewportY: 2 })
        assert.equal(readViewport(xterm).firstRow, -1)
        assert.deepEqual(found(xterm), [
            ['https://example.com/abc/def', [{ row: 0, startCol: 0, endCol: 11 }]],
            ['10.0.0.2', [{ row: 1, startCol: 4, endCol: 12 }]],
        ])
    })

    it('does not read past the top of the buffer', () => {
        const xterm = terminal(['\\orphan 10.0.0.9', 'x'], { cols: 20, rows: 2, viewportY: 0 })
        assert.equal(readViewport(xterm).firstRow, 0)
        assert.deepEqual(found(xterm).map(x => x[0]), ['10.0.0.9'])
    })

    it('keeps columns right with wide characters', () => {
        const xterm = terminal(['日本 /tmp/日本.txt'], { cols: 30, rows: 1, viewportY: 0 })
        assert.deepEqual(found(xterm), [['/tmp/日本.txt', [{ row: 0, startCol: 5, endCol: 18 }]]])
    })
})

describe('viewportSignature', () => {
    const lines = ['a', 'b', 'c', 'd']

    it('changes with the scroll position, the size, the buffer and the visible text only', () => {
        const base = viewportSignature(terminal(lines, { cols: 10, rows: 2, viewportY: 1 }))
        assert.equal(viewportSignature(terminal(lines, { cols: 10, rows: 2, viewportY: 1 })), base)
        assert.notEqual(viewportSignature(terminal(lines, { cols: 10, rows: 2, viewportY: 2 })), base)
        assert.notEqual(viewportSignature(terminal(lines, { cols: 11, rows: 2, viewportY: 1 })), base)
        assert.notEqual(viewportSignature(terminal(lines, { cols: 10, rows: 3, viewportY: 1 })), base)
        assert.notEqual(viewportSignature(terminal(lines, { cols: 10, rows: 2, viewportY: 1, type: 'alternate' })), base)
        assert.notEqual(viewportSignature(terminal(['a', 'b', 'X', 'd'], { cols: 10, rows: 2, viewportY: 1 })), base)
        assert.equal(viewportSignature(terminal(['a', 'b', 'c', 'X'], { cols: 10, rows: 2, viewportY: 1 })), base)
    })
})

describe('linesFromText', () => {
    it('gives one line per line of text', () => {
        const lines = linesFromText('a 10.0.0.1\r\nb /tmp/x.log\n')
        assert.deepEqual(lines.map(x => x.text), ['a 10.0.0.1', 'b /tmp/x.log', ''])
        assert.deepEqual(scan(lines, ALL, lines.length).matches.map(x => [x.text, x.segments[0]]).sort(), [
            ['/tmp/x.log', { row: 1, startCol: 2, endCol: 12 }],
            ['10.0.0.1', { row: 0, startCol: 2, endCol: 10 }],
        ])
    })
})
