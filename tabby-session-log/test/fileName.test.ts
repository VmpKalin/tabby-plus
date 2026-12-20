import assert from 'node:assert/strict'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { buildFileName, isDirectChild, renderFileName, sanitizeNamePart } from '../src/model/fileName'

const date = new Date(2026, 11, 20, 9, 5, 7)

describe('file name parts', () => {
    it('keeps ordinary names', () => {
        assert.equal(sanitizeNamePart('web-01.example.com'), 'web-01.example.com')
        assert.equal(sanitizeNamePart('Прод сервер'), 'Прод сервер')
    })

    it('removes path separators and traversal', () => {
        assert.equal(sanitizeNamePart('../../etc/passwd'), '_._etc_passwd')
        assert.equal(sanitizeNamePart('..\\..\\Windows\\win.ini'), '_._Windows_win.ini')
        assert.equal(sanitizeNamePart('..'), '')
        assert.equal(sanitizeNamePart('a/../b'), 'a_._b')
        assert.equal(sanitizeNamePart('C:\\Users\\bob'), 'C__Users_bob')
        for (const hostile of ['../x', '..\\x', '/abs', '\\\\server\\share', 'a\u0000/b', '....//....//x']) {
            const out = sanitizeNamePart(hostile)
            assert.ok(!/[/\\]/.test(out) && !out.includes('..'), `${hostile} -> ${out}`)
        }
    })

    it('removes control, zero-width and bidi characters', () => {
        assert.equal(sanitizeNamePart('a\x00b\x1b[31mc\r\nd\x7f\u009b'), 'ab[31mc d')
        assert.equal(sanitizeNamePart('log\u202egol.exe'), 'loggol.exe')
        assert.equal(sanitizeNamePart('a\u200bb\ufeff'), 'ab')
    })

    it('removes characters Windows rejects', () => {
        assert.equal(sanitizeNamePart('a<b>c:d"e|f?g*h'), 'a_b_c_d_e_f_g_h')
    })

    it('trims dots, spaces and leading dashes', () => {
        assert.equal(sanitizeNamePart('  .hidden. '), 'hidden')
        assert.equal(sanitizeNamePart('name. . .'), 'name')
        assert.equal(sanitizeNamePart('-rf'), '_rf')
        assert.equal(sanitizeNamePart('a   b\t\tc'), 'a b c')
    })

    it('defuses reserved Windows names', () => {
        for (const name of ['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9', 'nul.txt', 'COM1.log.old']) {
            assert.equal(sanitizeNamePart(name), '_' + name)
        }
        assert.equal(sanitizeNamePart('CONSOLE'), 'CONSOLE')
        assert.equal(sanitizeNamePart('COM10'), 'COM10')
    })

    it('caps the length without cutting a character in half', () => {
        assert.equal(sanitizeNamePart('x'.repeat(500)).length, 60)
        const emoji = sanitizeNamePart('😀'.repeat(100))
        assert.equal([...emoji].length, 50)
        assert.equal(Buffer.from(emoji).toString(), emoji)
        assert.ok(Buffer.byteLength(sanitizeNamePart('界'.repeat(500), 500)) <= 200)
        assert.equal(sanitizeNamePart('a'.repeat(59) + '. tail'), 'a'.repeat(59))
    })

    it('survives things that are not strings', () => {
        assert.equal(sanitizeNamePart(undefined), '')
        assert.equal(sanitizeNamePart({ toString: () => '../x' }), '')
        assert.equal(sanitizeNamePart(42), '')
    })
})

describe('file name template', () => {
    it('fills in the pieces', () => {
        assert.equal(renderFileName('{profile}_{date}_{time}', { profile: 'Web 01' }, date), 'Web 01_2026-12-20_09-05-07')
        assert.equal(renderFileName('{host}-{title}', { host: '10.0.0.5', title: 'bob@web: ~' }, date), '10.0.0.5-bob@web_~')
        assert.equal(renderFileName('{DATE} {Profile}', { profile: 'p' }, date), '2026-12-20 p')
    })

    it('tidies up after empty and unknown pieces', () => {
        assert.equal(renderFileName('{profile}_{host}_{date}', { profile: 'local' }, date), 'local_2026-12-20')
        assert.equal(renderFileName('{nothing}_{host}', {}, date), 'session')
        assert.equal(renderFileName('', { profile: 'p' }, date), 'p_2026-12-20_09-05-07')
        assert.equal(renderFileName(null, { profile: 'p' }, date), 'p_2026-12-20_09-05-07')
    })

    it('a hostile title cannot leave the folder', () => {
        for (const title of ['../../../etc/cron.d/x', '..\\..\\x', '/etc/passwd', 'C:\\Windows\\x', '\\\\server\\share\\x', '..', '.', '~/.ssh/authorized_keys', 'a\u0000b/../c']) {
            const name = buildFileName(renderFileName('{title}', { title }, date), 'log')
            assert.ok(!/[/\\:]/.test(name), name)
            for (const p of [path.posix, path.win32]) {
                const dir = p === path.posix ? '/var/logs/tabby' : 'C:\\Users\\bob\\logs'
                assert.ok(isDirectChild(dir, p.join(dir, name), p), `${title} -> ${name}`)
            }
        }
    })

    it('a template with separators is still one file name', () => {
        assert.equal(renderFileName('../{host}/{date}', { host: 'h' }, date), 'h_2026-12-20')
        assert.equal(renderFileName('logs\\{profile}', { profile: 'p' }, date), 'logs_p')
    })

    it('caps the whole name', () => {
        const name = renderFileName('{title}{title}{title}{profile}{host}', { title: 't'.repeat(100), profile: 'p'.repeat(100), host: 'h'.repeat(100) }, date)
        assert.equal(name.length, 120)
    })

    it('a reserved Windows name does not come back out of the final clean-up', () => {
        for (const reserved of ['nul', 'NUL', 'con', 'CON', 'aux', 'prn', 'com1', 'LPT9', 'nul.txt']) {
            for (const template of ['{title}', '{profile}', '_{host}_', reserved]) {
                const name = renderFileName(template, { title: reserved, profile: reserved, host: reserved }, date)
                assert.equal(name, `log_${reserved}`, `${template} with ${reserved}`)
                assert.ok(!/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(buildFileName(name, 'log')))
            }
        }
        assert.equal(renderFileName('{title}', { title: '_nul' }, date), 'log_nul')
        assert.equal(renderFileName('{title}_{date}', { title: 'nul' }, date), 'nul_2026-12-20')
        assert.equal(renderFileName('{title}', { title: 'null' }, date), 'null')
    })

    it('numbers taken names and rotated parts', () => {
        assert.equal(buildFileName('a', 'log'), 'a.log')
        assert.equal(buildFileName('a', 'log', 3), 'a-3.log')
        assert.equal(buildFileName('a', 'cast', 1, 2), 'a.part2.cast')
        assert.equal(buildFileName('a', 'cast', 2, 5), 'a-2.part5.cast')
    })
})

describe('path containment', () => {
    it('POSIX', () => {
        const p = path.posix
        assert.equal(isDirectChild('/logs', '/logs/a.log', p), true)
        assert.equal(isDirectChild('/logs/', '/logs/./a.log', p), true)
        assert.equal(isDirectChild('/logs', '/logs/..a.log', p), true)
        assert.equal(isDirectChild('/logs', '/logs', p), false)
        assert.equal(isDirectChild('/logs', '/logs/../a.log', p), false)
        assert.equal(isDirectChild('/logs', '/logs/sub/a.log', p), false)
        assert.equal(isDirectChild('/logs', '/logs2/a.log', p), false)
        assert.equal(isDirectChild('/logs', '/etc/passwd', p), false)
    })

    it('Windows', () => {
        const p = path.win32
        assert.equal(isDirectChild('C:\\logs', 'C:\\logs\\a.log', p), true)
        assert.equal(isDirectChild('C:\\logs', 'c:\\LOGS\\a.log', p), true)
        assert.equal(isDirectChild('C:\\logs', 'C:\\logs\\..\\a.log', p), false)
        assert.equal(isDirectChild('C:\\logs', 'C:\\logs\\sub\\a.log', p), false)
        assert.equal(isDirectChild('C:\\logs', 'C:\\logs/sub/a.log', p), false)
        assert.equal(isDirectChild('C:\\logs', 'D:\\logs\\a.log', p), false)
        assert.equal(isDirectChild('C:\\logs', '\\\\server\\share\\a.log', p), false)
        assert.equal(isDirectChild('C:\\logs', 'C:\\logs', p), false)
    })
})
