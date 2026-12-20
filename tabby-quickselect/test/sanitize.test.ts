import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { MAX_PASTE_LENGTH, buildPasteInput, openableUrl, preview, sanitizeText } from '../src/model/sanitize.ts'
import { buildPatterns, sanitizeAction, sanitizeCustomPatterns, MAX_CUSTOM_PATTERNS } from '../src/model/settings.ts'
import { BUILTIN_PATTERNS } from '../src/model/patterns.ts'

describe('sanitizeText', () => {
    it('keeps ordinary text, also outside ASCII', () => {
        for (const text of ['https://example.com/a?b=1&c=%20', '/home/me/файл 日本語.txt', 'a\u00a0b', 'emoji 👩‍💻 ok', 'tab-less']) {
            assert.equal(sanitizeText(text), text)
        }
    })

    it('removes line breaks and every other control character', () => {
        assert.equal(sanitizeText('rm -rf /\n'), 'rm -rf /')
        assert.equal(sanitizeText('a\r\nb\tc\x00d\x07e\x7ff'), 'abcdef')
        assert.equal(sanitizeText('a\x1b[201~b'), 'a[201~b')
        assert.equal(sanitizeText('a\x9b201~b\x85c\x9dd'), 'a201~bcd')
        assert.equal(sanitizeText('a\u2028b\u2029c'), 'abc')
        for (let code = 0; code < 0xa0; code++) {
            const expected = code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : ''
            assert.equal(sanitizeText(String.fromCharCode(code)), expected, `U+${code.toString(16)}`)
        }
    })

    it('removes the controls that reorder text on screen', () => {
        assert.equal(sanitizeText('a\u202eb\u202cc\u2066d\u2069e\u200ef\u200fg\u061ch\ufeffi'), 'abcdefghi')
    })

    it('caps the length', () => {
        assert.equal(sanitizeText('a'.repeat(MAX_PASTE_LENGTH + 10)).length, MAX_PASTE_LENGTH)
    })
})

describe('buildPasteInput', () => {
    it('types the text as it is, without a line break', () => {
        assert.equal(buildPasteInput('10.0.0.5', false), '10.0.0.5')
        assert.equal(buildPasteInput('ls\r\nrm -rf ~\n', false), 'lsrm -rf ~')
        assert.ok(!/[\r\n]/.test(buildPasteInput('a\nb\rc\x0bd\x0ce\x85f\u2028g', true)))
    })

    it('wraps it for a program that asked for bracketed paste', () => {
        assert.equal(buildPasteInput('a b', true), '\x1b[200~a b\x1b[201~')
    })

    it('cannot be made to close the paste early', () => {
        const data = buildPasteInput('x\x1b[201~; evil\x1b[200~', true)
        assert.equal(data, '\x1b[200~x[201~; evil[200~\x1b[201~')
        assert.equal(data.split('\x1b').length, 3)
    })

    it('sends nothing when nothing is left', () => {
        assert.equal(buildPasteInput('\x1b\r\n', true), '')
        assert.equal(buildPasteInput('', false), '')
    })
})

describe('openableUrl', () => {
    it('lets http and https through', () => {
        assert.equal(openableUrl('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c')
        assert.equal(openableUrl('http://10.0.0.5:8080'), 'http://10.0.0.5:8080/')
        assert.equal(openableUrl('HTTPS://Example.com'), 'https://example.com/')
        assert.equal(openableUrl('http://[::1]:3000/x'), 'http://[::1]:3000/x')
    })

    it('refuses every other scheme', () => {
        for (const text of [
            'file:///etc/passwd', 'file://server/share/x.exe', 'ftp://example.com/', 'ssh://host', 's3://bucket/key', 'javascript:alert(1)',
            'javascript://example.com/%0aalert(1)', 'data:text/html,x', 'vscode://file/x', 'ms-msdt:/id', 'mailto:a@b.c', 'tabby://run',
            'C:\\Windows\\System32\\calc.exe', '/usr/bin/open', '\\\\server\\share\\x.lnk', 'example.com', 'git@github.com:a/b.git', '',
        ]) {
            assert.equal(openableUrl(text), null, text)
        }
    })

    it('refuses addresses with a user name, control characters or spaces', () => {
        assert.equal(openableUrl('https://bank.example@evil.example/login'), null)
        assert.equal(openableUrl('https://user:pw@example.com/'), null)
        assert.equal(openableUrl('https://example.com/\nx'), null)
        assert.equal(openableUrl('https://example.com/\u202ex'), null)
        assert.equal(openableUrl('https://example.com/a b'), null)
        assert.equal(openableUrl(' https://example.com/'), null)
        assert.equal(openableUrl('https://'), null)
        assert.equal(openableUrl('http:example.com'), null)
    })
})

describe('preview', () => {
    it('shortens and cleans', () => {
        assert.equal(preview('abc'), 'abc')
        assert.equal(preview('a\nb'), 'ab')
        assert.equal(preview('x'.repeat(100), 10), 'xxxxxxxxx…')
    })
})

describe('settings', () => {
    it('reads custom patterns defensively', () => {
        assert.deepEqual(sanitizeCustomPatterns(null), [])
        assert.deepEqual(sanitizeCustomPatterns('x'), [])
        assert.deepEqual(sanitizeCustomPatterns([null, 5, {}, { name: 'a' }, { regex: 5 }, { name: '  n  ', regex: 'x+', ignoreCase: true }, { regex: 'y', enabled: false }]), [
            { name: 'n', regex: 'x+', ignoreCase: true, enabled: true },
            { name: 'Pattern 2', regex: 'y', ignoreCase: false, enabled: false },
        ])
        assert.equal(sanitizeCustomPatterns(Array.from({ length: 80 }, () => ({ regex: 'x' }))).length, MAX_CUSTOM_PATTERNS)
    })

    it('turns built-in patterns on and off, defaults for what is not said', () => {
        const defaults = buildPatterns(undefined, undefined).patterns.map(x => x.id)
        assert.deepEqual(defaults, BUILTIN_PATTERNS.filter(x => x.enabledByDefault).map(x => x.id))
        const some = buildPatterns({ url: false, quoted: true, hash: 'yes' }, null).patterns.map(x => x.id)
        assert.ok(!some.includes('url') && some.includes('quoted') && some.includes('hash'))
    })

    it('reports a custom pattern that is broken or unsafe and does not run it', () => {
        const { patterns, problems } = buildPatterns({}, [{ name: 'bad', regex: '(' }, { name: 'evil', regex: '(a+)+$' }, { name: 'good', regex: 'OPS-\\d+' }])
        assert.deepEqual(patterns.filter(x => x.custom).map(x => x.name), ['good'])
        assert.deepEqual(problems.map(x => x.name), ['bad', 'evil'])
        assert.ok(problems.every(x => x.message.length > 5))
    })

    it('knows two actions', () => {
        assert.equal(sanitizeAction('paste'), 'paste')
        assert.equal(sanitizeAction('copy'), 'copy')
        assert.equal(sanitizeAction('run'), 'copy')
        assert.equal(sanitizeAction(undefined), 'copy')
    })
})
