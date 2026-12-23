import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { looksLikeCommandLine } from '../src/model/guess'
import { zshEnvironment, zshLoader } from '../src/model/zshLoader'

const snippet = readFileSync(new URL('../src/scripts/tabby-blocks.zsh', import.meta.url), 'utf8')
const hasZsh = spawnSync('zsh', ['-c', 'true']).status === 0

function runZsh (files: Record<string, string>, options: { zdotdir?: boolean } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'tabby-blocks-'))
    try {
        const home = join(root, 'home')
        const own = join(root, 'own dir')
        const loader = join(root, 'loader')
        for (const directory of [home, own, loader]) {
            mkdirSync(directory)
        }
        writeFileSync(join(loader, '.zshenv'), zshLoader(snippet))
        for (const [name, text] of Object.entries(files)) {
            writeFileSync(join(options.zdotdir ? own : home, name), text)
        }
        const base: Record<string, string> = { HOME: home, PATH: process.env.PATH!, TERM: 'xterm', ...options.zdotdir ? { ZDOTDIR: own } : {} }
        const result = spawnSync('zsh', ['-i', '--login'], {
            env: { ...base, ...zshEnvironment('/bin/zsh', ['--login'], base, loader) },
            input: 'echo "Z=${ZDOTDIR-unset} T=${TABBY_BLOCKS_ZDOTDIR-unset}"\nfalse\nexit 0\n',
            encoding: 'utf8',
            timeout: 10000,
        })
        return { text: result.stdout + result.stderr, own }
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
}

const START_UP = { '.zshenv': 'echo ENV\n', '.zprofile': 'echo PROFILE\n', '.zshrc': 'echo RC\nPS1="me%% "\nprecmd() { true }\n', '.zlogin': 'echo LOGIN\n' }

test('zsh reads all of the user\'s start-up files, once, and sends marks', { skip: !hasZsh }, () => {
    for (const zdotdir of [false, true]) {
        const { text, own } = runZsh(START_UP, { zdotdir })
        for (const word of ['ENV', 'PROFILE', 'RC', 'LOGIN']) {
            assert.equal(text.match(new RegExp(`^${word}$`, 'gm'))?.length, 1, `${word} ${text}`)
        }
        assert.ok(text.includes(`Z=${zdotdir ? own : 'unset'} T=unset`), text)
        assert.ok(text.includes('\x1b]133;C'), 'command start')
        assert.ok(text.includes('\x1b]133;D;1'), 'exit status of false')
        assert.ok(text.includes('\x1b]133;A'), 'prompt')
    }
})

test('the snippet in ~/.zshrc as well does not send marks twice', { skip: !hasZsh }, () => {
    const once = runZsh(START_UP).text.match(/133;C/g)?.length
    assert.equal(runZsh({ ...START_UP, '.zshrc': START_UP['.zshrc'] + snippet }).text.match(/133;C/g)?.length, once)
})

test('only an ordinary zsh is touched', () => {
    assert.deepEqual(zshEnvironment('/bin/zsh', ['--login'], {}, '/d'), { ZDOTDIR: '/d' })
    assert.deepEqual(zshEnvironment('zsh', [], { ZDOTDIR: '/mine' }, '/d'), { ZDOTDIR: '/d', TABBY_BLOCKS_ZDOTDIR: '/mine' })
    for (const [command, args] of [['/bin/bash', []], ['zsh', ['-f']], ['zsh', ['--no-rcs']], ['zsh', ['-c', 'x']], ['/x/notzsh', []]] as [string, string[]][]) {
        assert.deepEqual(zshEnvironment(command, args, {}, '/d'), {})
    }
})

test('what looks like a prompt with a command', () => {
    for (const line of ['me@web:~$ ls', 'aholoiad@mac ansible % ansible all -m ping', 'PS C:\\Users> dir', '\u276f git st', '\u279c  dir git:(main) ls', 'root@x:/# id', 'mysql> select 1;']) {
        assert.equal(looksLikeCommandLine(line), true, line)
    }
    for (const line of ['me@web:~$ ', '', 'Password: ', '[sudo] password for me: ', 'Continue? [Y/n] y', 'TASK [Upgrade] ****']) {
        assert.equal(looksLikeCommandLine(line), false, line)
    }
})
