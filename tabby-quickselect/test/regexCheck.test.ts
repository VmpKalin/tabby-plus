import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { MAX_REGEX_LENGTH, RegexCheckError, checkRegexSafety, compileUserRegex } from '../src/model/regexCheck.ts'

const ok = (source: string, ignoreCase = false) => assert.doesNotThrow(() => compileUserRegex(source, ignoreCase), source)
const bad = (source: string, reason?: RegExp) => assert.throws(() => compileUserRegex(source), (error: unknown) => {
    assert.ok(error instanceof RegexCheckError, `${source}: ${String(error)}`)
    if (reason) {
        assert.match(error.message, reason, source)
    }
    return true
}, source)

describe('compileUserRegex', () => {
    it('accepts what people write for hints', () => {
        for (const source of [
            'OPS-\\d+', '\\b[A-Z]{2,10}-\\d+\\b', 'ticket: ([A-Z]+-\\d+)', '[\\w.-]+\\.log', 'https?://[^\\s"]+', '\\d+\\.\\d+\\.\\d+\\.\\d+',
            '(?:\\d{1,3}\\.){3}\\d{1,3}', '[0-9a-f]{7,40}', '(?<=id: )\\w+', '(?<![\\w])req-[0-9a-f]{8}(?![\\w])', '[^\\s@]+@[^\\s.]+\\.\\w+',
            'sha256:[0-9a-f]{64}', '(?:/[\\w.-]+)+', '(foo|bar)+', '(?:-?\\d)+', '(?:[a-z0-9]{1,63}\\.){1,8}com', '(\\w+\\.){2}x', '^\\s*at (\\S+)',
            '\\$\\{[A-Z_]+\\}', '[A-Z]:\\\\[^\\s]+', 'a{2}', 'x{', '[\\]\\\\]+', '[^]x', '\\u00e9t\\xe9', '(?<name>ab)c', 'pod/(\\S+)', '\\bERR\\d{4}\\b',
            '[a-z]+(?:-[a-z]+)*', '(\\d+)ms', 'key=("[^"]*"|\\S+)',
        ]) {
            ok(source)
        }
        ok('ops-\\d+', true)
    })

    it('gives a compiled expression with the g and d flags', () => {
        const regex = compileUserRegex('a(b)', true)
        assert.equal(regex.flags, 'dgi')
    })

    it('reports a syntax error as such', () => {
        for (const source of ['(', '[a', 'a)', '*a', 'a{2,1}', '(?<n', '\\', '[z-a]', '(?x)']) {
            bad(source)
        }
    })

    it('refuses nested repeats', () => {
        for (const source of ['(a+)+', '(a+)+$', '(a*)*', '(a+)*b', '(\\w+\\s?)+$', '(.*)*', '([a-z]+)+\\d', '(?:a+){2,}', '(a{1,100})+', '((ab)+)+', '(x+x+)+y', '(\\d+)+\\.', '(?:(?:a+)b?)+a']) {
            bad(source, /repeat/)
        }
    })

    it('refuses optional parts and overlapping alternatives inside a repeat', () => {
        bad('(a?a)+', /optional/)
        bad('(a|a)+', /alternatives/)
        bad('(a|ab)+c', /alternatives/)
        bad('(\\w|\\d)+', /alternatives/)
        bad('(a|b|)+', /nothing|alternatives/)
        bad('(.|\\s)+x', /alternatives/)
        bad('(a?)+', /nothing/)
        bad('(?:\\b)+')
    })

    it('refuses more than one repeat the next character does not end', () => {
        bad('.*a.*b', /More than one/)
        bad('.+.+x', /More than one/)
        bad('\\S+@\\S+\\.\\S+', /More than one/)
        bad('\\w+\\d+$', /More than one/)
        bad('(?:\\w+\\w){3}', /More than one/)
        bad('a*a*a*b', /More than one/)
    })

    it('refuses too many counted choices', () => {
        bad('\\w{1,60}\\w{1,60}\\w{1,60}x', /Too many/)
        bad('(?:a|a){20}', /Too many/)
        bad('(?:a?){30}a{30}', /Too many/)
        bad('a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?aaaaaaaaaaaaaaaa', /Too many/)
    })

    it('refuses back-references, empty and oversized expressions', () => {
        bad('(a)\\1', /Back-references/)
        bad('(?<x>a)\\k<x>', /Back-references/)
        bad('', /empty/)
        bad('   ', /empty/)
        bad('a?', /match nothing/)
        bad('\\b', /match nothing/)
        bad('a'.repeat(MAX_REGEX_LENGTH + 1), /longer/)
    })

    it('treats a large count as a repeat without limit', () => {
        bad('(a{1,3}){500}', /repeat/)
        ok('[0-9a-f]{128}')
    })

    it('knows character classes well enough to tell what overlaps', () => {
        ok('[a-c]+d[a-c]+e')
        bad('[a-d]+d[a-d]+d', /More than one/)
        ok('[^,]+,[^;]+;')
        bad('[^;]+,[^,]+;', /More than one/)
        ok('\\d+x\\d+y')
        bad('\\w+x\\w+y', /More than one/)
        ok('A+a+b', false)
        assert.throws(() => compileUserRegex('A+a+a', true), /More than one/)
        ok('\\D+1\\D+2')
        ok('é+e+x')
    })

    it('what it accepts stays fast on hostile input', () => {
        const accepted = ['[\\w.-]+\\.log', '(?:/[\\w.-]+)+', '(?:[a-z0-9]{1,63}\\.){1,8}com', '(foo|bar)+', '\\b[A-Z]{2,10}-\\d+\\b', '(\\w+\\.){2}x', '[a-z]+(?:-[a-z]+)*', '[^\\s@]+@[^\\s.]+\\.\\w+']
        const lines = ['a', 'a.', '/a', 'foo', 'A-', 'a-', 'a@', 'a.a.', 'foobar', '.'].map(x => x.repeat(Math.ceil(2000 / x.length)))
        const started = Date.now()
        for (const source of accepted) {
            const regex = compileUserRegex(source)
            for (const line of lines) {
                regex.lastIndex = 0
                let count = 0
                while (regex.exec(line) && count++ < 5000) {
                    // keep going
                }
            }
        }
        assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`)
    })
})

describe('checkRegexSafety', () => {
    it('does not need the expression to compile first', () => {
        assert.throws(() => checkRegexSafety('(a+)+'), RegexCheckError)
        assert.doesNotThrow(() => checkRegexSafety('abc'))
    })
})
