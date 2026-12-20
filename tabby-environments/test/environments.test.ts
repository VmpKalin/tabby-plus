import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
    DEFAULT_ENVIRONMENTS, Environment, EnvironmentRule, SUGGESTED_RULES, compileValue, contrastColor, defaultLabel, globMatches,
    matchEnvironment, newEnvironmentId, nextTabColor, resolveEnvironment, ruleMatches, ruleValueError, sanitizeColor, sanitizeEnvironments, sanitizeRules,
} from '../src/model/environments.ts'

const envs = DEFAULT_ENVIRONMENTS
const rule = (environment: string, field: EnvironmentRule['field'], value: string): EnvironmentRule => ({ environment, field, value })

describe('defaults', () => {
    it('production asks before dangerous commands, the others never', () => {
        assert.deepEqual(envs.map(x => [x.id, x.confirm]), [['production', 'dangerous'], ['staging', 'off'], ['development', 'off']])
    })

    it('survive their own clean-up unchanged', () => {
        assert.deepEqual(sanitizeEnvironments(envs), envs)
        assert.deepEqual(sanitizeRules(SUGGESTED_RULES, envs), SUGGESTED_RULES)
    })
})

describe('sanitizeEnvironments', () => {
    it('drops what is not an environment and duplicate ids', () => {
        const raw = [null, 'x', [], { id: 'a' }, { name: 'n' }, { id: 'a', name: 'A' }, { id: 'a', name: 'again' }, { id: ' ', name: 'x' }]
        assert.deepEqual(sanitizeEnvironments(raw).map(x => x.id), ['a'])
        assert.deepEqual(sanitizeEnvironments('nope'), [])
        assert.deepEqual(sanitizeEnvironments(undefined), [])
    })

    it('fills in label, colour and mode', () => {
        assert.deepEqual(sanitizeEnvironments([{ id: 'q', name: ' Quality lab ', color: 'red', confirm: 'sometimes' }]), [
            { id: 'q', name: 'Quality lab', label: 'QUALI', color: '#8b8d98', confirm: 'off' } satisfies Environment,
        ])
    })

    it('lets nothing but a hex colour into CSS', () => {
        assert.equal(sanitizeColor('#ABCDEF'), '#abcdef')
        assert.equal(sanitizeColor('#abc'), '#abc')
        for (const bad of ['red', '#abcd', 'url(x)', '#12345g', 'red; background: url(//x)', '', null, 5, '#fff)']) {
            assert.equal(sanitizeColor(bad), '#8b8d98')
        }
    })

    it('caps lengths and the number of environments', () => {
        const many = Array.from({ length: 80 }, (_, i) => ({ id: `e${i}`, name: 'x'.repeat(100), label: 'y'.repeat(100) }))
        const result = sanitizeEnvironments(many)
        assert.equal(result.length, 50)
        assert.equal(result[0].name.length, 40)
        assert.equal(result[0].label.length, 10)
    })
})

describe('sanitizeRules', () => {
    it('drops rules of unknown environments, unknown fields and empty values', () => {
        assert.deepEqual(sanitizeRules([
            rule('production', 'host', ' *prod* '), rule('gone', 'host', 'x'), { environment: 'staging', field: 'colour', value: 'x' },
            rule('staging', 'name', ' '), null, 'x', rule('staging', 'profile', 'ssh:custom:1'),
        ], envs), [rule('production', 'host', '*prod*'), rule('staging', 'profile', 'ssh:custom:1')])
    })
})

describe('globs and regular expressions in rules', () => {
    it('glob: whole value, case-insensitive', () => {
        assert.equal(compileValue('*prod*')('db1.PROD.example.com'), true)
        assert.equal(compileValue('*prod*')('reproduction'), true)
        assert.equal(compileValue('prod')('prod-db'), false)
        assert.equal(compileValue('prod-*')('prod-db'), true)
        assert.equal(compileValue('db-??')('db-01'), true)
        assert.equal(compileValue('db-??')('db-001'), false)
        assert.equal(compileValue('10.0.*')('10.0.3.4'), true)
        assert.equal(compileValue('10.0.*')('10x0.3.4'), false)
        assert.equal(compileValue('a(b')('a(b'), true)
    })

    it('glob matching stays fast on a hostile pattern', () => {
        const started = Date.now()
        assert.equal(globMatches('*a'.repeat(140) + 'b', 'a'.repeat(500)), false)
        assert.ok(Date.now() - started < 500)
    })

    it('/…/ is a regular expression found anywhere', () => {
        assert.equal(compileValue('/^db\\d+\\.prod\\./')('DB12.prod.example.com'), true)
        assert.equal(compileValue('/^db\\d+\\.prod\\./')('web.prod.example.com'), false)
        assert.equal(compileValue('/prod/i')('my-PROD-box'), true)
    })

    it('a refused regular expression matches nothing and says why', () => {
        assert.equal(compileValue('/(a+)+$/')('aaaa'), false)
        assert.match(ruleValueError('host', '/(a+)+$/')!, /repeat/)
        assert.ok(ruleValueError('host', '/(/'))
        assert.equal(ruleValueError('host', '*prod*'), null)
        assert.equal(ruleValueError('profile', '/(/'), null)
    })
})

describe('matching', () => {
    const rules = [
        rule('development', 'profile', 'ssh:custom:sandbox'),
        rule('production', 'group', 'Prod*'),
        rule('staging', 'name', '*staging*'),
        rule('production', 'host', '*.prod.example.com'),
    ]

    it('explicit profile id', () => {
        assert.equal(matchEnvironment(rules, envs, { id: 'ssh:custom:sandbox', host: 'x.prod.example.com' })?.id, 'development')
        assert.equal(ruleMatches(rules[0], { name: 'ssh:custom:sandbox' }), false)
    })

    it('group name, including the groups around it', () => {
        assert.equal(matchEnvironment(rules, envs, { groups: ['Databases', 'Production EU'] })?.id, 'production')
        assert.equal(matchEnvironment(rules, envs, { groups: ['Databases'] }), null)
    })

    it('profile name and host', () => {
        assert.equal(matchEnvironment(rules, envs, { name: 'API (staging)' })?.id, 'staging')
        assert.equal(matchEnvironment(rules, envs, { host: 'db1.prod.example.com' })?.id, 'production')
        assert.equal(matchEnvironment(rules, envs, { name: 'db1.prod.example.com' }), null)
    })

    it('the first matching rule decides', () => {
        assert.equal(matchEnvironment(rules, envs, { name: 'staging box', host: 'a.prod.example.com' })?.id, 'staging')
        assert.equal(matchEnvironment([...rules].reverse(), envs, { name: 'staging box', host: 'a.prod.example.com' })?.id, 'production')
    })

    it('a local shell without host or group matches no host or group rule', () => {
        assert.equal(matchEnvironment(rules, envs, { id: 'local:zsh', name: 'zsh' }), null)
        assert.equal(matchEnvironment(rules, envs, {}), null)
    })

    it('a rule of a deleted environment is skipped', () => {
        assert.equal(matchEnvironment([rule('gone', 'host', '*'), rule('staging', 'host', '*')], envs, { host: 'h' })?.id, 'staging')
    })
})

describe('resolveEnvironment', () => {
    const rules = [rule('production', 'host', '*prod*')]
    const facts = { host: 'prod1' }

    it('a choice made by hand wins over the rules', () => {
        assert.equal(resolveEnvironment('staging', rules, envs, facts)?.id, 'staging')
        assert.equal(resolveEnvironment(null, rules, envs, facts), null)
        assert.equal(resolveEnvironment(undefined, rules, envs, facts)?.id, 'production')
    })

    it('a chosen environment that was deleted hands back to the rules', () => {
        assert.equal(resolveEnvironment('gone', rules, envs, facts)?.id, 'production')
    })
})

describe('helpers', () => {
    it('newEnvironmentId', () => {
        assert.equal(newEnvironmentId('Pre-Prod EU', envs), 'pre-prod-eu')
        assert.equal(newEnvironmentId('Production', envs), 'production-2')
        assert.equal(newEnvironmentId('Тест', envs), 'environment')
    })

    it('defaultLabel', () => {
        assert.equal(defaultLabel('Quality lab'), 'QUALI')
        assert.equal(defaultLabel('QA'), 'QA')
    })

    it('contrastColor', () => {
        assert.equal(contrastColor('#000'), '#ffffff')
        assert.equal(contrastColor('#ffffff'), '#000000')
        assert.equal(contrastColor('#f5a524'), '#000000')
        assert.equal(contrastColor('#1c2024'), '#ffffff')
        assert.equal(contrastColor('nonsense'), '#000000')
    })
})

describe('nextTabColor', () => {
    const RED = '#e5484d'
    const AMBER = '#f5a524'
    const colors = [RED, AMBER, '#30a46c']
    const ask = (q: Partial<Parameters<typeof nextTabColor>[0]>) => nextTabColor({ state: {}, current: null, profileColor: null, wanted: null, environmentColors: colors, ...q })

    it('gives the tab the environment colour and remembers its own', () => {
        assert.deepEqual(ask({ state: { first: true }, current: '#123456', wanted: RED }), { color: RED, state: { applied: RED, saved: '#123456' } })
        assert.deepEqual(ask({ state: { first: true }, wanted: RED }), { color: RED, state: { applied: RED, saved: null } })
    })

    it('gives the tab its own colour back when the environment goes', () => {
        assert.deepEqual(ask({ state: { applied: RED, saved: '#123456' }, current: RED }), { color: '#123456', state: {} })
        assert.deepEqual(ask({ state: { applied: RED, saved: null }, current: RED }), { color: null, state: {} })
    })

    it('follows a change of environment without losing the tab\'s own colour', () => {
        assert.deepEqual(ask({ state: { applied: RED, saved: '#123456' }, current: RED, wanted: AMBER }), { color: AMBER, state: { applied: AMBER, saved: '#123456' } })
    })

    it('leaves a colour picked by hand alone, with and without the environment', () => {
        assert.deepEqual(ask({ state: { applied: RED, saved: null }, current: '#0000ff', wanted: RED }), { color: '#0000ff', state: { applied: RED, saved: null } })
        assert.deepEqual(ask({ state: { applied: RED, saved: null }, current: '#0000ff' }), { color: '#0000ff', state: {} })
        assert.deepEqual(ask({ state: { applied: RED, saved: null }, current: '#0000ff', wanted: AMBER }), { color: AMBER, state: { applied: AMBER, saved: '#0000ff' } })
    })

    it('a restored tab still wearing an environment colour: not taken for its own', () => {
        assert.deepEqual(ask({ state: { first: true }, current: RED, wanted: RED, profileColor: '#00ff00' }), { color: RED, state: { applied: RED, saved: '#00ff00' } })
        assert.deepEqual(ask({ state: { first: true }, current: AMBER, wanted: RED }), { color: RED, state: { applied: RED, saved: null } })
    })

    it('a restored tab wearing an environment colour with no environment any more: back to the profile colour', () => {
        assert.deepEqual(ask({ state: { first: true }, current: RED }), { color: null, state: {} })
        assert.deepEqual(ask({ state: { first: true }, current: RED, profileColor: '#00ff00' }), { color: '#00ff00', state: {} })
    })

    it('... but not when that is the profile\'s own colour, another colour, or picked later', () => {
        assert.deepEqual(ask({ state: { first: true }, current: RED, profileColor: RED }), { color: RED, state: {} })
        assert.deepEqual(ask({ state: { first: true }, current: '#123456' }), { color: '#123456', state: {} })
        assert.deepEqual(ask({ state: {}, current: RED }), { color: RED, state: {} })
    })
})
