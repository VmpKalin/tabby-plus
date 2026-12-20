import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ConfirmMode } from '../src/model/environments.ts'
import { ECHO_WAIT_MS, GuardQuestion, InputGuard, isOnlyReports } from '../src/model/inputGuard.ts'
import { DEFAULT_DANGEROUS_PATTERNS, PatternSet } from '../src/model/patterns.ts'

const ESC = '\x1b'
const patterns = new PatternSet(DEFAULT_DANGEROUS_PATTERNS)
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/** A shell that echoes: the screen shows the prompt and whatever was forwarded since the last Enter */
function setup (options: { mode?: ConfirmMode, echo?: boolean } = {}) {
    const world = {
        mode: options.mode ?? 'dangerous' as ConfirmMode,
        echo: options.echo ?? true,
        alternate: false,
        pasteConfirmed: false,
        screen: '$ ' as string|null,
        sent: [] as string[],
        questions: [] as GuardQuestion[],
        waits: [] as number[],
        answers: [] as ((confirmed: boolean) => void)[],
        /** Answers the oldest open question */
        async answer (confirmed: boolean): Promise<void> {
            await tick()
            world.answers.shift()!(confirmed)
            await tick()
        },
    }
    const guard = new InputGuard({
        mode: () => world.mode,
        alternateScreen: () => world.alternate,
        readScreen: () => world.screen,
        patterns: () => patterns,
        pasteConfirmed: () => world.pasteConfirmed,
        ask: question => {
            world.questions.push(question)
            return new Promise(resolve => world.answers.push(resolve))
        },
        wait: async ms => {
            world.waits.push(ms)
        },
        forward: data => {
            const text = data.toString('utf-8')
            world.sent.push(text)
            const echoed = text.replace(/\x1b\[20[01]~/g, '')
            if (world.echo && world.screen !== null) {
                for (const c of echoed) {
                    world.screen = c === '\r' || c === '\n' ? '$ ' : c === '\x7f' ? world.screen.slice(0, -1) : c < ' ' ? world.screen : world.screen + c
                }
            }
        },
    })
    const feed = (...chunks: string[]): void => chunks.forEach(x => guard.feed(Buffer.from(x, 'utf-8')))
    const typeLine = (text: string): void => feed(...Array.from(text))
    return { world, guard, feed, typeLine }
}

describe('InputGuard', () => {
    it('passes ordinary commands straight through, in order and unchanged', () => {
        const { world, typeLine, feed } = setup()
        typeLine('ls -la')
        feed('\r')
        assert.equal(world.sent.join(''), 'ls -la\r')
        assert.deepEqual(world.questions, [])
    })

    it('holds the Enter of a dangerous command; Run sends it', async () => {
        const { world, typeLine, feed } = setup()
        typeLine('rm -rf /srv')
        feed('\r')
        assert.equal(world.sent.join(''), 'rm -rf /srv')
        assert.equal(world.questions.length, 1)
        assert.deepEqual(world.questions[0].kind === 'command' && world.questions[0].shown, { kind: 'typed', text: 'rm -rf /srv' })
        await world.answer(true)
        assert.equal(world.sent.join(''), 'rm -rf /srv\r')
    })

    it('Cancel sends no Enter and leaves the line in the shell as typed', async () => {
        const { world, typeLine, feed } = setup()
        typeLine('rm -rf /srv')
        feed('\r')
        await world.answer(false)
        assert.equal(world.sent.join(''), 'rm -rf /srv')

        // The line is still known: correcting it and pressing Enter again works
        feed(...Array.from({ length: 'rm -rf /srv'.length }, () => '\x7f'))
        typeLine('ls')
        feed('\r')
        assert.equal(world.questions.length, 1)
        assert.ok(world.sent.join('').endsWith('ls\r'))

        // ... and pressing Enter on the same dangerous line asks again
        typeLine('reboot')
        feed('\r')
        assert.equal(world.questions.length, 2)
    })

    it('what is typed behind a cancelled Enter is dropped; terminal reports still go through', async () => {
        const { world, typeLine, feed } = setup()
        typeLine('reboot')
        feed('\r', `${ESC}[O`, 'y', '\r', `${ESC}[I`)
        await world.answer(false)
        assert.equal(world.sent.join(''), `reboot${ESC}[O${ESC}[I`)
        assert.equal(world.questions.length, 1)
    })

    it('what is typed behind a confirmed Enter follows it, and is guarded in turn', async () => {
        const { world, typeLine, feed } = setup()
        typeLine('reboot')
        feed('\r', 'l', 's', '\r', ...Array.from('poweroff'), '\r', 'x')
        await world.answer(true)
        assert.equal(world.sent.join(''), 'reboot\rls\rpoweroff')
        assert.equal(world.questions.length, 2)
        await world.answer(true)
        assert.equal(world.sent.join(''), 'reboot\rls\rpoweroff\rx')
    })

    it('history recall: the line is read off the screen', async () => {
        const { world, feed } = setup()
        feed(`${ESC}[A`)
        world.screen = '$ sudo systemctl stop nginx'
        feed('\r')
        assert.deepEqual(world.questions[0].kind === 'command' && world.questions[0].shown, { kind: 'screen', text: '$ sudo systemctl stop nginx' })
        await world.answer(false)
        assert.equal(world.sent.join(''), `${ESC}[A`)

        world.screen = '$ ls'
        feed('\r')
        assert.equal(world.questions.length, 1)
    })

    it('Ctrl-C and Ctrl-U forget a dangerous line', () => {
        const { world, typeLine, feed } = setup()
        typeLine('reboot')
        feed('\x03')
        world.screen = '$ '
        feed('\r')
        typeLine('reboot')
        feed('\x15')
        world.screen = '$ '
        feed('\r')
        assert.deepEqual(world.questions, [])
    })

    it('always: asks for every command, not for an empty Enter', async () => {
        const { world, typeLine, feed } = setup({ mode: 'always' })
        feed('\r')
        assert.deepEqual(world.questions, [])
        typeLine('ls')
        feed('\r')
        assert.deepEqual(world.questions, [{ kind: 'command', shown: { kind: 'typed', text: 'ls' }}])
        await world.answer(true)
        assert.equal(world.sent.join(''), '\rls\r')
    })

    it('always, no echo: waits once for the echo, then asks without showing what was typed', async () => {
        const { world, typeLine, feed } = setup({ mode: 'always', echo: false })
        world.screen = 'Enter the secret then press Enter '
        typeLine('hunter2')
        feed('\r')
        await tick()
        assert.deepEqual(world.waits, [ECHO_WAIT_MS])
        assert.deepEqual(world.questions, [{ kind: 'command', shown: { kind: 'hidden', reason: 'not-echoed' }}])
        assert.equal(JSON.stringify(world.questions).includes('hunter2'), false)
    })

    it('a slow echo that arrives during the wait is taken into account', async () => {
        const { world, typeLine, feed } = setup({ mode: 'always', echo: false })
        typeLine('uptime')
        feed('\r')
        world.screen = '$ uptime'
        await tick()
        assert.deepEqual(world.questions, [{ kind: 'command', shown: { kind: 'typed', text: 'uptime' }}])
    })

    it('never asks at a password prompt', () => {
        for (const mode of ['dangerous', 'always'] as const) {
            const { world, typeLine, feed } = setup({ mode, echo: false })
            world.screen = '[sudo] password for deploy: '
            typeLine('rm -rf / is my password')
            feed('\r')
            assert.deepEqual(world.questions, [])
            assert.deepEqual(world.waits, [])
            assert.ok(world.sent.join('').endsWith('\r'))
        }
    })

    it('never asks in the alternate screen, and knows nothing about the line afterwards', () => {
        const { world, typeLine, feed } = setup({ mode: 'always' })
        world.alternate = true
        typeLine(':!rm -rf /')
        feed('\r')
        assert.deepEqual(world.questions, [])
        world.alternate = false
        world.screen = '$ '
        typeLine('ls')
        world.screen = '$ ls'
        feed('\r')
        // Not known as typed any more: shown as the screen has it
        assert.deepEqual(world.questions, [{ kind: 'command', shown: { kind: 'screen', text: '$ ls' } }])
    })

    it('does nothing at all when the environment is not guarded', () => {
        const { world, typeLine, feed } = setup({ mode: 'off' })
        typeLine('rm -rf /')
        feed('\r', `${ESC}[200~a\rb${ESC}[201~`)
        assert.deepEqual(world.questions, [])
        assert.equal(world.sent.length, 10)
    })

    it('a command sent with its Enter onto a line that is not known is still judged', async () => {
        const { world, feed } = setup()
        feed('\t')
        feed('sudo reboot\r')
        assert.deepEqual(world.questions, [{ kind: 'command', shown: { kind: 'screen', text: '$ sudo reboot' }, pattern: world.questions[0]?.kind === 'command' ? world.questions[0].pattern : '' }])
        await world.answer(false)
        assert.deepEqual(world.sent, ['\t'])
    })

    it('becoming guarded in the middle of a line: the line is read off the screen', () => {
        const { world, typeLine, feed } = setup({ mode: 'off' })
        typeLine('rm -rf /srv')
        world.mode = 'dangerous'
        feed('\r')
        assert.deepEqual(world.questions[0].kind === 'command' && world.questions[0].shown, { kind: 'screen', text: '$ rm -rf /srv' })
    })

    it('a multi-line paste always asks, also when harmless; Cancel sends nothing', async () => {
        const { world, feed } = setup()
        const paste = `${ESC}[200~echo one\recho two${ESC}[201~`
        feed(paste)
        assert.deepEqual(world.questions, [{ kind: 'paste', text: 'echo one\recho two', lines: 2 }])
        assert.deepEqual(world.sent, [])
        await world.answer(false)
        assert.deepEqual(world.sent, [])
        feed(paste)
        await world.answer(true)
        assert.deepEqual(world.sent, [paste])
    })

    it('several lines without paste markers ask as one paste', async () => {
        const { world, feed } = setup()
        feed('cd /\rls\r')
        assert.deepEqual(world.questions, [{ kind: 'paste', text: 'cd /\nls\n', lines: 2 }])
        await world.answer(true)
        assert.deepEqual(world.sent, ['cd /\rls\r'])
    })

    it('a paste Tabby has already asked about is not asked about again', () => {
        const { world, feed } = setup({ mode: 'always' })
        world.pasteConfirmed = true
        feed(`${ESC}[200~rm -rf a\rrm -rf b${ESC}[201~`, 'reboot\r')
        assert.deepEqual(world.questions, [])
        assert.equal(world.sent.length, 2)
    })

    it('a confirmed paste that has to wait its turn is still not asked about again', async () => {
        const { world, typeLine, feed } = setup({ mode: 'always' })
        typeLine('reboot')
        feed('\r')
        // Arrives while the question about "reboot" is open; the flag is gone when its turn comes
        const paste = `${ESC}[200~echo a\recho b${ESC}[201~`
        world.pasteConfirmed = true
        feed(paste)
        world.pasteConfirmed = false
        await world.answer(true)
        assert.equal(world.questions.length, 1)
        assert.deepEqual(world.sent.slice(-2), ['\r', paste])
    })

    it('an unconfirmed paste that waits its turn is asked about, whatever the flag says by then', async () => {
        const { world, typeLine, feed } = setup({ mode: 'always' })
        typeLine('reboot')
        feed('\r')
        feed(`${ESC}[200~echo a\recho b${ESC}[201~`)
        world.pasteConfirmed = true
        await world.answer(true)
        assert.equal(world.questions.length, 2)
        assert.equal(world.questions[1].kind, 'paste')
    })

    it('Ctrl-O is held like Enter', async () => {
        const { world, typeLine, feed } = setup()
        typeLine('rm -rf /srv')
        feed('\x0f')
        assert.equal(world.questions.length, 1)
        await world.answer(false)
        assert.equal(world.sent.join(''), 'rm -rf /srv')
    })

    it('a terminal never shown: a command sent with its Enter is judged as known text', async () => {
        // No screen yet: empty cursor line, or none at all
        for (const screen of ['', null]) {
            const { world, feed } = setup({ echo: false })
            world.screen = screen
            feed('ls -la\r')
            assert.deepEqual(world.questions, [])
            feed('sudo systemctl restart nginx\r')
            assert.deepEqual(world.questions[0].kind === 'command' && world.questions[0].shown, { kind: 'typed', text: 'sudo systemctl restart nginx' })
            await world.answer(false)
            assert.deepEqual(world.sent, ['ls -la\r'])
        }
    })

    it('a terminal never shown, always: asks and shows the command sent', () => {
        const { world, feed } = setup({ mode: 'always', echo: false })
        world.screen = ''
        feed('uptime\r')
        assert.deepEqual(world.questions, [{ kind: 'command', shown: { kind: 'typed', text: 'uptime' } }])
    })

    it('a single-line paste is typed text: its Enter is judged with it', async () => {
        const { world, feed } = setup()
        feed(`${ESC}[200~rm -rf /srv/old${ESC}[201~`)
        assert.deepEqual(world.questions, [])
        feed('\r')
        assert.deepEqual(world.questions[0].kind === 'command' && world.questions[0].shown, { kind: 'typed', text: 'rm -rf /srv/old' })
    })

    it('a command sent with its Enter (snippet, broadcast) is held whole', async () => {
        const { world, feed } = setup()
        feed('docker compose down\r')
        assert.deepEqual(world.sent, [])
        assert.deepEqual(world.questions[0].kind === 'command' && world.questions[0].shown, { kind: 'typed', text: 'docker compose down' })
        await world.answer(false)
        assert.deepEqual(world.sent, [])
    })

    it('Alt+Enter and other escape sequences are not an Enter', () => {
        const { world, typeLine, feed } = setup({ mode: 'always' })
        typeLine('ls')
        feed(`${ESC}\r`, `${ESC}[A`, '\t')
        assert.deepEqual(world.questions, [])
    })

    it('a closed guard forwards nothing, also not after a late answer', async () => {
        const { world, guard, typeLine, feed } = setup()
        typeLine('reboot')
        feed('\r')
        guard.close()
        await world.answer(true)
        feed('x')
        assert.equal(world.sent.join(''), 'reboot')
    })

    it('a failing dialog counts as Cancel', async () => {
        const sent: string[] = []
        const guard = new InputGuard({
            mode: () => 'always',
            alternateScreen: () => false,
            readScreen: () => null,
            patterns: () => patterns,
            pasteConfirmed: () => false,
            ask: () => Promise.reject(new Error('no window')),
            wait: async () => undefined,
            forward: data => sent.push(data.toString()),
        })
        guard.feed(Buffer.from('ls\r'))
        await tick()
        guard.feed(Buffer.from('x'))
        assert.deepEqual(sent, ['x'])
    })

    it('a failing screen read does not block typing', () => {
        const sent: string[] = []
        const guard = new InputGuard({
            mode: () => 'always',
            alternateScreen: () => false,
            readScreen: () => { throw new Error('gone') },
            patterns: () => patterns,
            pasteConfirmed: () => false,
            ask: async () => false,
            wait: async () => undefined,
            forward: data => sent.push(data.toString()),
        })
        guard.feed(Buffer.from('ls'))
        guard.feed(Buffer.from('\r'))
        assert.deepEqual(sent, ['ls', '\r'])
    })
})

describe('isOnlyReports', () => {
    it('tells the terminal\'s own answers from typing', () => {
        assert.equal(isOnlyReports(`${ESC}[O`), true)
        assert.equal(isOnlyReports(`${ESC}[I${ESC}[5;1R`), true)
        assert.equal(isOnlyReports(`${ESC}[Ox`), false)
        assert.equal(isOnlyReports('\r'), false)
        assert.equal(isOnlyReports(''), false)
    })
})
