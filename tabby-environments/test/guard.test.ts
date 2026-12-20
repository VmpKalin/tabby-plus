import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EnterQuestion, countLines, decideEnter, decideMultiline, isEchoed, looksLikePasswordPrompt, visibleText } from '../src/model/guard.ts'
import { EMPTY_LINE, LineState, UNKNOWN_LINE } from '../src/model/lineTracker.ts'
import { DEFAULT_DANGEROUS_PATTERNS, PatternSet } from '../src/model/patterns.ts'

const patterns = new PatternSet(DEFAULT_DANGEROUS_PATTERNS)
const known = (text: string): LineState => ({ known: true, text })
const PROMPT = 'root@db1:~# '

/** An Enter typed after `text`, with the terminal showing `screen` */
function typed (mode: EnterQuestion['mode'], text: string, screen: string|null = PROMPT + text, final = false) {
    return decideEnter({ mode, sent: known(text), line: known(text), screen, patterns, final })
}
function unknown (mode: EnterQuestion['mode'], screen: string|null) {
    return decideEnter({ mode, sent: UNKNOWN_LINE, line: UNKNOWN_LINE, screen, patterns })
}

describe('decideEnter: off', () => {
    it('never asks', () => {
        assert.deepEqual(typed('off', 'rm -rf /'), { action: 'pass' })
        assert.deepEqual(unknown('off', PROMPT + 'reboot'), { action: 'pass' })
    })
})

describe('decideEnter: dangerous', () => {
    it('asks for a dangerous line and shows it as typed', () => {
        const d = typed('dangerous', 'rm -rf /var/lib/app')
        assert.equal(d.action, 'ask')
        assert.deepEqual(d.action === 'ask' && d.shown, { kind: 'typed', text: 'rm -rf /var/lib/app' })
        assert.ok(d.action === 'ask' && d.pattern)
    })

    it('lets an ordinary line and an empty line through', () => {
        assert.deepEqual(typed('dangerous', 'ls -la'), { action: 'pass' })
        assert.deepEqual(typed('dangerous', ''), { action: 'pass' })
        assert.deepEqual(typed('dangerous', '   '), { action: 'pass' })
    })

    it('unknown line: reads the screen, prompt and all', () => {
        const d = unknown('dangerous', PROMPT + 'sudo systemctl stop postgresql')
        assert.equal(d.action, 'ask')
        assert.deepEqual(d.action === 'ask' && d.shown, { kind: 'screen', text: PROMPT.trim() + ' sudo systemctl stop postgresql' })
        assert.deepEqual(unknown('dangerous', PROMPT + 'ls'), { action: 'pass' })
    })

    it('unknown line and an unreadable screen: lets it through', () => {
        assert.deepEqual(unknown('dangerous', null), { action: 'pass' })
        assert.deepEqual(unknown('dangerous', '   '), { action: 'pass' })
    })

    it('typed line not on the screen yet: looks again, then judges the typed text', () => {
        assert.deepEqual(typed('dangerous', 'reboot', PROMPT + 'reb'), { action: 'recheck' })
        const d = typed('dangerous', 'reboot', PROMPT + 'reb', true)
        assert.deepEqual(d.action === 'ask' && d.shown, { kind: 'typed', text: 'reboot' })
        assert.deepEqual(typed('dangerous', 'ls', PROMPT, true), { action: 'pass' })
    })

    it('typed line rewritten by the shell: what the screen shows is tried too', () => {
        // "!!" expanded by the shell to the previous command
        const d = typed('dangerous', 'sudo !!', PROMPT + 'sudo rm -rf /srv/app', true)
        assert.deepEqual(d.action === 'ask' && d.shown, { kind: 'screen', text: PROMPT.trim() + ' sudo rm -rf /srv/app' })
    })

    it('a command sent together with its Enter is judged in full', () => {
        const d = decideEnter({ mode: 'dangerous', sent: EMPTY_LINE, line: known('docker system prune -af'), screen: PROMPT, patterns })
        assert.deepEqual(d.action === 'ask' && d.shown, { kind: 'typed', text: 'docker system prune -af' })
    })
})

describe('decideEnter: always', () => {
    it('asks for every non-empty line it can see on the screen', () => {
        const d = typed('always', 'ls -la')
        assert.deepEqual(d, { action: 'ask', shown: { kind: 'typed', text: 'ls -la' } })
        assert.deepEqual(typed('always', ''), { action: 'pass' })
    })

    it('unknown line: shows the screen line, or says it cannot show the command', () => {
        assert.deepEqual(unknown('always', PROMPT + 'make deploy'), { action: 'ask', shown: { kind: 'screen', text: PROMPT.trim() + ' make deploy' } })
        assert.deepEqual(unknown('always', null), { action: 'ask', shown: { kind: 'hidden', reason: 'unknown' } })
        assert.deepEqual(unknown('always', ''), { action: 'ask', shown: { kind: 'hidden', reason: 'unknown' } })
    })

    it('typed text the terminal does not show is never put in the dialog', () => {
        const secret = 'hunter2-not-a-command'
        assert.deepEqual(typed('always', secret, 'Enter the code and press Enter '), { action: 'recheck' })
        const d = typed('always', secret, 'Enter the code and press Enter ', true)
        assert.deepEqual(d, { action: 'ask', shown: { kind: 'hidden', reason: 'not-echoed' } })
        assert.equal(JSON.stringify(d).includes(secret), false)
    })

    it('an unreadable screen hides the typed text as well', () => {
        assert.deepEqual(typed('always', 'ls', null), { action: 'ask', shown: { kind: 'hidden', reason: 'not-echoed' } })
    })
})

describe('password prompts', () => {
    const prompts = [
        '[sudo] password for deploy: ', 'Password:', "deploy@db1's password: ", "Enter passphrase for key '/home/me/.ssh/id_ed25519': ",
        'Enter password: ', 'Verification code: ', 'Password for user postgres: ', 'New password: ', 'Enter PIN for token: ', 'Mot de passe (password)：',
    ]
    for (const prompt of prompts) {
        it(`never asks at: ${prompt}`, () => {
            assert.equal(looksLikePasswordPrompt(prompt), true)
            for (const mode of ['dangerous', 'always'] as const) {
                assert.deepEqual(typed(mode, 'rm -rf / hunter2', prompt), { action: 'pass' })
                assert.deepEqual(unknown(mode, prompt), { action: 'pass' })
            }
        })
    }

    it('a shell prompt is not one', () => {
        for (const line of ['root@db1:~# ', 'me@host:~/passwords$ ', 'PS C:\\> ', 'db=# ', '$ echo password: secret', 'mysql> ']) {
            assert.equal(looksLikePasswordPrompt(line), false, line)
        }
    })

    it('a line the terminal echoes is not a password, whatever it ends in', () => {
        const d = typed('always', 'echo Password:', PROMPT + 'echo Password:')
        assert.equal(d.action, 'ask')
    })
})

describe('isEchoed', () => {
    it('compares the end of the screen line, ignoring trailing blanks', () => {
        assert.equal(isEchoed(known('ls -la '), '$ ls -la'), true)
        assert.equal(isEchoed(known('ls'), '$ ls   '), true)
        assert.equal(isEchoed(known('ls'), '$ l'), false)
        assert.equal(isEchoed(known(''), 'anything'), true)
        assert.equal(isEchoed(known('ls'), null), null)
        assert.equal(isEchoed(UNKNOWN_LINE, '$ ls'), null)
    })
})

describe('decideMultiline', () => {
    it('always asks on a guarded environment unless Tabby has asked already', () => {
        assert.equal(decideMultiline('dangerous', false), 'ask')
        assert.equal(decideMultiline('always', false), 'ask')
        assert.equal(decideMultiline('off', false), 'pass')
        assert.equal(decideMultiline('always', true), 'pass')
    })
})

describe('visibleText', () => {
    it('makes control characters visible', () => {
        assert.equal(visibleText('ls\x1b[31m\x07\x00\x7f'), 'ls␛[31m␇␀␡')
        assert.equal(visibleText('a\tb'), 'a␉b')
        assert.equal(visibleText('a\u0085b\u009bc'), 'a<U+0085>b<U+009B>c')
    })

    it('makes invisible and direction-changing characters visible', () => {
        assert.equal(visibleText('rm \u202egnp.exe'), 'rm <U+202E>gnp.exe')
        assert.equal(visibleText('a\u200bb\ufeffc\u2066d'), 'a<U+200B>b<U+FEFF>c<U+2066>d')
    })

    it('shows line breaks of every kind as a mark and a break', () => {
        assert.equal(visibleText('a\rb\nc\r\nd'), 'a⏎\nb⏎\nc⏎\nd')
    })

    it('leaves ordinary text alone, also non-Latin', () => {
        assert.equal(visibleText('echo "Zoë → 日本語 😀"'), 'echo "Zoë → 日本語 😀"')
    })

    it('caps length and line count', () => {
        assert.ok(visibleText('x'.repeat(5000)).length < 1600)
        assert.ok(visibleText('x'.repeat(5000)).endsWith('\n…'))
        const many = visibleText(Array.from({ length: 100 }, (_, i) => `l${i}`).join('\n'))
        assert.equal(many.split('\n').length, 26)
        assert.ok(many.endsWith('\n…'))
    })
})

describe('countLines', () => {
    it('counts lines, not the trailing break', () => {
        assert.equal(countLines('a'), 1)
        assert.equal(countLines('a\n'), 1)
        assert.equal(countLines('a\rb'), 2)
        assert.equal(countLines('a\r\nb\r\n'), 2)
        assert.equal(countLines('a\n\nb'), 3)
    })
})
