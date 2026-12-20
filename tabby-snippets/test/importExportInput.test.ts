import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ImportError, mergeImport, parseImport, serializeSnippets } from '../src/core/importExport.ts'
import { buildTerminalInput, isMultiline, stripPasteMarkers, trimCommand } from '../src/core/input.ts'
import { Snippet } from '../src/core/model.ts'

const rejects = (value: unknown, pattern: RegExp) => {
    assert.throws(() => parseImport(typeof value === 'string' ? value : JSON.stringify(value)), (error: unknown) => {
        assert.ok(error instanceof ImportError, String(error))
        assert.match(error.message, pattern)
        return true
    })
}

describe('parseImport', () => {
    it('reads the exported shape', () => {
        assert.deepEqual(parseImport(JSON.stringify({
            format: 'tabby-plus-snippets',
            version: 1,
            groups: ['Docker', 'Empty'],
            snippets: [
                { name: 'Logs', command: 'docker logs {{c}}', group: 'Docker', tags: ['a'], description: 'd', scope: { profileIds: ['p'], hostPattern: '*.x' } },
                { name: 'Up', command: 'uptime' },
            ],
        })), {
            groups: ['Docker', 'Empty'],
            snippets: [
                { name: 'Logs', command: 'docker logs {{c}}', group: 'Docker', tags: ['a'], description: 'd', scope: { profileIds: ['p'], hostPattern: '*.x' } },
                { name: 'Up', command: 'uptime' },
            ],
        })
    })

    it('reads a bare list and a file with a BOM', () => {
        assert.deepEqual(parseImport('\uFEFF[{"name":"a","command":"b"}]'), { groups: [], snippets: [{ name: 'a', command: 'b' }] })
        assert.deepEqual(parseImport('[]'), { groups: [], snippets: [] })
    })

    it('ignores unknown fields, ids and nulls', () => {
        assert.deepEqual(parseImport(JSON.stringify({
            future: { x: 1 },
            snippets: [{ id: 'old', name: 'a', command: 'b', color: 'red', group: null, tags: null, scope: { profileIds: null, later: 1 } }],
        })), { groups: [], snippets: [{ name: 'a', command: 'b' }] })
    })

    it('keeps the command text exactly, including line breaks and trailing space', () => {
        assert.equal(parseImport(JSON.stringify([{ name: 'a', command: ' line1\n  line2 \n' }])).snippets[0].command, ' line1\n  line2 \n')
    })

    it('rejects text that is not JSON', () => {
        rejects('{nope', /Not a valid JSON file/)
        rejects('', /Not a valid JSON file/)
    })

    it('rejects the wrong top-level shapes', () => {
        rejects('"text"', /Expected an object/)
        rejects('42', /Expected an object/)
        rejects('null', /Expected an object/)
        rejects({}, /\$\.snippets must be a list/)
        rejects({ snippets: {} }, /\$\.snippets must be a list/)
        rejects({ snippets: [], groups: 'x' }, /\$\.groups must be a list of strings/)
        rejects({ snippets: [], groups: [1] }, /\$\.groups must be a list of strings/)
    })

    it('rejects other formats and newer versions', () => {
        rejects({ format: 'something-else', snippets: [] }, /Not a snippets file/)
        rejects({ version: 2, snippets: [] }, /newer version/)
        rejects({ version: '1', snippets: [] }, /version must be/)
        rejects({ version: 0, snippets: [] }, /version must be/)
    })

    it('rejects malformed snippets and says where', () => {
        rejects([{ name: 'ok', command: 'x' }, 'str'], /\$\.snippets\[1\] must be an object/)
        rejects([[]], /\$\.snippets\[0\] must be an object/)
        rejects([{ command: 'x' }], /\$\.snippets\[0\]\.name must be a non-empty string/)
        rejects([{ name: '  ', command: 'x' }], /\$\.snippets\[0\]\.name/)
        rejects([{ name: 'a' }], /\$\.snippets\[0\]\.command/)
        rejects([{ name: 'a', command: ['x'] }], /\$\.snippets\[0\]\.command/)
        rejects([{ name: 'a', command: 'x', group: 3 }], /\$\.snippets\[0\]\.group must be a string/)
        rejects([{ name: 'a', command: 'x', tags: 'a,b' }], /\$\.snippets\[0\]\.tags must be a list of strings/)
        rejects([{ name: 'a', command: 'x', tags: ['a', 1] }], /\$\.snippets\[0\]\.tags/)
        rejects([{ name: 'a', command: 'x', description: [] }], /\$\.snippets\[0\]\.description/)
        rejects([{ name: 'a', command: 'x', scope: 'prod' }], /\$\.snippets\[0\]\.scope must be an object/)
        rejects([{ name: 'a', command: 'x', scope: { profileIds: 'p' } }], /\$\.snippets\[0\]\.scope\.profileIds/)
        rejects([{ name: 'a', command: 'x', scope: { hostPattern: 1 } }], /\$\.snippets\[0\]\.scope\.hostPattern/)
    })
})

describe('serializeSnippets / mergeImport', () => {
    const existing: Snippet[] = [
        { id: '1', name: 'Logs', command: 'docker logs {{c}}', group: 'Docker', tags: ['t'] },
        { id: '2', name: 'Up', command: 'uptime', scope: { hostPattern: '*.prod' } },
    ]

    it('round-trips through export and import without ids', () => {
        const text = serializeSnippets(existing, ['Empty'])
        assert.ok(!text.includes('"id"'))
        assert.deepEqual(parseImport(text), {
            groups: ['Empty', 'Docker'],
            snippets: existing.map(({ id: _id, ...rest }) => rest),
        })
    })

    it('importing your own export changes nothing', () => {
        const result = mergeImport(existing, ['Empty'], parseImport(serializeSnippets(existing, ['Empty'])), () => 'new')
        assert.deepEqual(result, { snippets: existing, groups: ['Empty', 'Docker'], added: 0, skipped: 2 })
    })

    it('appends new snippets with fresh ids and merges group order', () => {
        let n = 0
        const result = mergeImport(existing, ['Docker'], {
            groups: ['K8s', 'Docker'],
            snippets: [
                { name: 'Logs', command: 'docker logs {{c}}', group: 'Docker' },
                { name: 'Logs', command: 'docker logs {{c}}', group: 'Other' },
                { name: 'Pods', command: 'kubectl get pods', group: 'K8s' },
                { name: 'Pods', command: 'kubectl get pods', group: 'K8s' },
            ],
        }, () => `new${++n}`)
        assert.deepEqual(result.snippets.map(x => x.id), ['1', '2', 'new1', 'new2'])
        assert.deepEqual([result.added, result.skipped], [2, 2])
        assert.deepEqual(result.groups, ['Docker', 'K8s', 'Other'])
        assert.equal(existing.length, 2)
    })
})

describe('buildTerminalInput', () => {
    const ESC = '\x1b'

    it('inserts a single line as it is and adds Enter only when running', () => {
        assert.equal(buildTerminalInput('ls -la', { run: false, bracketedPaste: false }), 'ls -la')
        assert.equal(buildTerminalInput('ls -la', { run: true, bracketedPaste: false }), 'ls -la\r')
    })

    it('never lets a trailing line break run an inserted snippet', () => {
        assert.equal(buildTerminalInput('ls\n', { run: false, bracketedPaste: false }), 'ls')
        assert.equal(buildTerminalInput('ls\r\n\r\n', { run: false, bracketedPaste: true }), `${ESC}[200~ls${ESC}[201~`)
        assert.equal(buildTerminalInput('ls\n\n', { run: true, bracketedPaste: false }), 'ls\r')
    })

    it('wraps in bracketed paste and puts Enter after the end marker', () => {
        assert.equal(buildTerminalInput('a\nb', { run: false, bracketedPaste: true }), `${ESC}[200~a\rb${ESC}[201~`)
        assert.equal(buildTerminalInput('a\nb', { run: true, bracketedPaste: true }), `${ESC}[200~a\rb${ESC}[201~\r`)
    })

    it('normalises LF and CRLF to CR and keeps blank lines', () => {
        assert.equal(buildTerminalInput('a\r\nb\n\nc\rd', { run: false, bracketedPaste: false }), 'a\rb\r\rc\rd')
    })

    it('removes paste markers hidden in the text', () => {
        const hostile = `echo safe${ESC}[201~\nrm -rf x${ESC}[200~`
        assert.equal(buildTerminalInput(hostile, { run: false, bracketedPaste: true }), `${ESC}[200~echo safe\rrm -rf x${ESC}[201~`)
    })

    it('sends nothing for an empty snippet, even when running', () => {
        assert.equal(buildTerminalInput('', { run: true, bracketedPaste: true }), '')
        assert.equal(buildTerminalInput('\n\r\n', { run: true, bracketedPaste: false }), '')
    })

    it('keeps leading whitespace, tabs, backslashes and non-ASCII text', () => {
        assert.equal(buildTerminalInput('  cd C:\\Users\\Zoë\t# ü', { run: false, bracketedPaste: false }), '  cd C:\\Users\\Zoë\t# ü')
    })

    it('knows what counts as multi-line', () => {
        assert.ok(isMultiline('a\nb'))
        assert.ok(isMultiline('a\r\nb\n'))
        assert.ok(!isMultiline('a\n'))
        assert.ok(!isMultiline('a'))
        assert.equal(trimCommand('a \n\r\n'), 'a ')
    })
})

describe('bracketed-paste markers inside the text', () => {
    const ESC = '\x1b'
    const START = `${ESC}[200~`
    const END = `${ESC}[201~`

    it('removes a marker that only forms once another one is taken out', () => {
        const nested = `echo safe${ESC}[20${END}1~\nrm -rf x`
        assert.equal(stripPasteMarkers(nested), 'echo safe\nrm -rf x')
        assert.equal(buildTerminalInput(nested, { run: false, bracketedPaste: true }), `${START}echo safe\rrm -rf x${END}`)
    })

    it('handles deep nesting and both markers mixed', () => {
        const deep = `a${ESC}[20${ESC}[20${END}1~1~b${ESC}[2${START}00~c${ESC}[20${START}1~d`
        const stripped = stripPasteMarkers(deep)
        assert.equal(stripped, 'abcd')
        const sent = buildTerminalInput(deep, { run: true, bracketedPaste: true })
        assert.equal(sent, `${START}abcd${END}\r`)
    })

    it('leaves text without markers alone', () => {
        assert.equal(stripPasteMarkers(`${ESC}[31mred${ESC}[0m [201~`), `${ESC}[31mred${ESC}[0m [201~`)
    })
})
