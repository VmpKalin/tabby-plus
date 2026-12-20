import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkRegex, lineLimitForDegree } from '../src/model/regexSafety.ts'
import { exampleTriggers } from '../src/model/trigger.ts'

const codes = (source: string, caseInsensitive = false): string[] => checkRegex(source, caseInsensitive).issues.map(x => x.code)
const accepted = (source: string, caseInsensitive = false): void => {
    const check = checkRegex(source, caseInsensitive)
    assert.ok(check.ok, `${source} should be accepted, got ${check.issues.map(x => x.code).join()}`)
}
const refused = (source: string, code: string, caseInsensitive = false): void => {
    const check = checkRegex(source, caseInsensitive)
    assert.ok(!check.ok, `${source} should be refused`)
    assert.ok(check.issues.some(x => x.code === code && x.severity === 'error'), `${source}: expected ${code}, got ${check.issues.map(x => x.code).join()}`)
}

describe('checkRegex: basics', () => {
    it('refuses empty, over-long and invalid patterns', () => {
        refused('', 'empty')
        refused('a'.repeat(501), 'too-long')
        refused('(', 'syntax')
        refused('[a-', 'syntax')
        refused('a{2,1}', 'syntax')
        refused(undefined as any, 'empty')
    })

    it('refuses patterns that match empty text', () => {
        refused('a*', 'matches-empty')
        refused('x|', 'matches-empty')
        refused('^', 'matches-empty')
        refused('\\b', 'matches-empty')
        refused('(?:foo)?', 'matches-empty')
    })

    it('accepts ordinary patterns without warnings', () => {
        for (const source of [
            'error', 'error|fatal|panic|exception', 'warn(ing)?', '\\bFAILED\\b|\\bfailed\\b',
            '\\d+\\.\\d+\\.\\d+\\.\\d+', '(\\d{1,3}\\.){3}\\d{1,3}', '^\\[\\d{4}-\\d{2}-\\d{2}\\]', 'https?://\\S+',
            '[A-Z]{3,}-\\d+', 'exit code [1-9]\\d*', '(?<level>ERROR|WARN)\\s', '(?:foo|bar)+', '[\\]]x', '[^\\]]+x',
            'a{3}', '\\{literal\\}', 'x{,3}', '\\u00e9t\\xe9', 'costs \\$\\d+', '(?<!un)expected', '(?=.{3})abc',
        ]) {
            accepted(source)
            assert.deepEqual(codes(source), [], source)
        }
    })

    it('accepts every shipped example', () => {
        for (const trigger of exampleTriggers()) {
            assert.deepEqual(codes(trigger.regex, trigger.caseInsensitive), [], trigger.regex)
        }
    })
})

describe('checkRegex: catastrophic shapes', () => {
    it('refuses nested quantifiers', () => {
        for (const source of [
            '(a+)+', '(a+)+$', '(?:a+)*b', '(\\w+\\s?)+$', '(.*,)+x', '((ab)+)+c', '(a+){5}b', '(a{1,5})+b',
            '(\\w+\\.?)+', '(x+x+)+y', '([a-z]+)*=', '(?<n>\\d+)+z', '(a+?)+b', '(\\w+a)+', '(ab?b?)+c', '(\\d+\\.\\d+,)+',
            '(a|b+)+c', '((a+)b)+c', '(?=(a+)+b)a',
        ]) {
            refused(source, 'nested-quantifier')
        }
    })

    it('refuses repeated groups that can match nothing', () => {
        refused('(a?)+b', 'empty-repetition')
        refused('(a*)*b', 'empty-repetition')
        refused('(a*)+b', 'empty-repetition')
        refused('(|a)+b', 'empty-repetition')
        refused('(a?){30}a{30}', 'empty-repetition')
        refused('(\\b)+a', 'empty-repetition')
    })

    it('refuses ambiguous alternatives under repetition', () => {
        refused('(a|aa)+$', 'ambiguous-alternation')
        refused('(a|ab)+c', 'ambiguous-alternation')
        refused('(\\w|\\d)+x', 'ambiguous-alternation')
        refused('(.|a)+x', 'ambiguous-alternation')
        refused('((a|ab)(c|bc))+x', 'ambiguous-alternation')
        refused('(A|a)+x', 'ambiguous-alternation', true)
        refused('(a|(a))+x', 'ambiguous-alternation')
        accepted('(a|(b))+x')
    })

    it('accepts repetition that is unambiguous', () => {
        for (const source of [
            '(\\w+\\.)+com', '(,\\s*\\d+)+', '(-?\\d+,)+x', '(\\s+\\w+)+!', '(foo|bar)+', '(error|exception)+', '(ab|ba)+',
            '(\\d|[a-f])+z', '(a+){2}', '(ab)+', '(a|b)+', '(\\.[a-z]+)+', '(A|a)+x',
        ]) {
            accepted(source)
        }
    })

    it('counts competing open-ended repetitions and limits the line length for them', () => {
        assert.equal(checkRegex('\\d+x').lineLimit, undefined)
        assert.equal(checkRegex('error.*').lineLimit, undefined)
        assert.equal(checkRegex('\\d+\\.\\d+\\.\\d+\\.\\d+').lineLimit, undefined)
        assert.equal(checkRegex('a+x|a+y|a+z|a+w|a+v').lineLimit, undefined)
        assert.equal(checkRegex('.*error.*').lineLimit, 250)
        assert.equal(checkRegex('\\s+\\s+x').lineLimit, 250)
        assert.equal(checkRegex('.*foo.*bar.*baz').lineLimit, 100)
        assert.deepEqual(codes('.*error.*'), ['overlapping-repetitions'])
        assert.ok(checkRegex('.*error.*').ok)
        refused('.*.*.*.*x', 'too-many-repetitions')
        refused('\\d+\\d+\\d+\\d+x', 'too-many-repetitions')
        refused('(\\w+)(\\w*)(\\w*)(\\w*)!', 'too-many-repetitions')
        refused('a{1,20}a{1,20}a{1,20}a{1,20}b', 'too-many-repetitions')
        refused('(ab)+(ab)+(ab)+(ab)+c', 'too-many-repetitions')
        assert.equal(lineLimitForDegree(1), undefined)
    })

    it('warns about backreferences', () => {
        assert.deepEqual(codes('(a)\\1'), ['backreference'])
        assert.equal(checkRegex('(a)\\1').lineLimit, 250)
        assert.equal(checkRegex('(a*)\\1\\1\\1b').lineLimit, 250)
        assert.equal(checkRegex('(?<q>a+)\\k<q>b').lineLimit, 250)
        assert.equal(checkRegex('(a)\\1.*x.*y.*').lineLimit, 100)
        assert.equal(checkRegex('\\k').lineLimit, undefined)
        const slow = new RegExp('(a*)\\1\\1\\1b', 'g')
        const started = Date.now()
        slow.exec('a'.repeat(250))
        assert.ok(Date.now() - started < 100)
        assert.deepEqual(codes('(?<q>["\'])x\\k<q>'), ['backreference'])
    })

    it('stays fast on the patterns it accepts', () => {
        const hostile = ['a'.repeat(2000), 'a.'.repeat(1000), 'foo bar '.repeat(250), `${'1,'.repeat(1000)}!`, ' '.repeat(2000)]
        for (const source of ['(\\w+\\.)+com', '(,\\s*\\d+)+x', '(foo|bar)+!', '(-?\\d+,)+x', '(\\s+\\w+)+!', '(a|b)+c', '\\d+\\.\\d+\\.\\d+\\.\\d+']) {
            const check = checkRegex(source)
            assert.ok(check.ok)
            const regex = new RegExp(source, 'g')
            const started = Date.now()
            for (const line of hostile) {
                regex.lastIndex = 0
                regex.exec(line.slice(0, check.lineLimit ?? 2000))
            }
            assert.ok(Date.now() - started < 1000, `${source} took ${Date.now() - started} ms`)
        }
    })

    it('keeps limited patterns affordable at their line limit', () => {
        for (const source of ['.*a.*b', '.*foo.*bar.*baz', '\\s+\\s+x', 'a*a*a*b']) {
            const check = checkRegex(source)
            assert.ok(check.ok && check.lineLimit, source)
            const regex = new RegExp(source, 'g')
            const started = Date.now()
            for (const line of ['a'.repeat(2000), 'foobar'.repeat(400), ' '.repeat(2000)]) {
                regex.lastIndex = 0
                regex.exec(line.slice(0, check.lineLimit))
            }
            assert.ok(Date.now() - started < 2000, `${source} took ${Date.now() - started} ms`)
        }
    })
})
