import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
    buildTmuxAttachCommand,
    isTmuxVersionOutput,
    normalizeTmuxSessionName,
    openShellChannelForProfile,
    probeTmux,
    quotePosixShellArg,
    resolveTmuxShellCommand,
} from '../src/session/shellChannel.ts'
import type { SSHExecChannelLike, SSHShellChannelOptions } from '../src/session/shellChannel.ts'

/** Mimics russh: events that happened before subscribe() are replayed synchronously */
function fakeExecChannel (stdout: string | null, closes = true): SSHExecChannelLike & { closedByProbe: boolean } {
    const channel = {
        closedByProbe: false,
        data$: {
            subscribe: (next: (value: Uint8Array) => void) => {
                if (stdout !== null) {
                    next(new TextEncoder().encode(stdout))
                }
                return { unsubscribe: () => undefined }
            },
        },
        closed$: {
            subscribe: (next: (value: void) => void) => {
                if (closes) {
                    next()
                }
                return { unsubscribe: () => undefined }
            },
        },
        close: async () => {
            channel.closedByProbe = true
        },
    }
    return channel
}

describe('POSIX shell quoting', () => {
    it('wraps plain words and escapes single quotes', () => {
        assert.equal(quotePosixShellArg('main'), `'main'`)
        assert.equal(quotePosixShellArg('my session'), `'my session'`)
        assert.equal(quotePosixShellArg(`it's`), `'it'\\''s'`)
        assert.equal(quotePosixShellArg('$(reboot);`id`"x"\\'), `'$(reboot);\`id\`"x"\\'`)
        assert.equal(quotePosixShellArg(''), `''`)
    })
})

describe('tmux session name', () => {
    it('is off for anything that is not a string', () => {
        assert.equal(normalizeTmuxSessionName(null), null)
        assert.equal(normalizeTmuxSessionName(undefined), null)
        assert.equal(normalizeTmuxSessionName(true), null)
    })

    it('uses the default name for a blank value', () => {
        assert.equal(normalizeTmuxSessionName(''), 'main')
        assert.equal(normalizeTmuxSessionName('   '), 'main')
    })

    it('rewrites the characters tmux rewrites', () => {
        assert.equal(normalizeTmuxSessionName('  work  '), 'work')
        assert.equal(normalizeTmuxSessionName('a.b:c'), 'a_b_c')
        assert.equal(normalizeTmuxSessionName('dé 日本'), 'dé 日本')
        assert.equal(normalizeTmuxSessionName('-dash'), '-dash')
    })

    it('rejects control characters and absurd lengths', () => {
        assert.throws(() => normalizeTmuxSessionName('a\nrm -rf'), /control characters/)
        assert.throws(() => normalizeTmuxSessionName('a\tb'), /control characters/)
        assert.throws(() => normalizeTmuxSessionName('\x1b[31m'), /control characters/)
        assert.throws(() => normalizeTmuxSessionName('x'.repeat(201)), /too long/)
    })
})

describe('tmux attach command', () => {
    it('attaches or creates, with the name as one quoted word', () => {
        assert.equal(buildTmuxAttachCommand('main'), `tmux -u new-session -A -s 'main'`)
        assert.equal(buildTmuxAttachCommand(`a b'; reboot #`), `tmux -u new-session -A -s 'a b'\\''; reboot #'`)
    })
})

describe('tmux probe', () => {
    it('recognises version output, also behind rc-file noise', () => {
        assert.equal(isTmuxVersionOutput('tmux 3.3a\n'), true)
        assert.equal(isTmuxVersionOutput('Welcome!\r\ntmux next-3.5\r\n'), true)
        assert.equal(isTmuxVersionOutput('bash: line 1: tmux: command not found\n'), false)
        assert.equal(isTmuxVersionOutput('tmux is not a thing here\n'), false)
        assert.equal(isTmuxVersionOutput(''), false)
    })

    it('reports present / missing / unknown', async () => {
        const commands: string[] = []
        assert.equal(await probeTmux(async command => {
            commands.push(command)
            return fakeExecChannel('tmux 3.3a\n')
        }), 'present')
        assert.deepEqual(commands, ['tmux -V'])

        assert.equal(await probeTmux(async () => fakeExecChannel(null)), 'missing')
        assert.equal(await probeTmux(async () => fakeExecChannel('sh: tmux: not found\n')), 'missing')
        assert.equal(await probeTmux(async () => {
            throw new Error('channel open refused')
        }), 'unknown')
    })

    it('gives up on a host that never answers and closes the channel', async () => {
        const channel = fakeExecChannel(null, false)
        assert.equal(await probeTmux(async () => channel, 20), 'unknown')
        assert.equal(channel.closedByProbe, true)
    })
})

describe('shell command for a profile', () => {
    it('is a normal shell when tmux is off, without probing', async () => {
        let probed = false
        const result = await resolveTmuxShellCommand(null, async () => {
            probed = true
            return fakeExecChannel('tmux 3.3a\n')
        })
        assert.deepEqual(result, { command: null, notice: null })
        assert.equal(probed, false)
    })

    it('falls back to a shell with a notice when tmux is missing', async () => {
        const result = await resolveTmuxShellCommand('main', async () => fakeExecChannel('bash: tmux: command not found\n'))
        assert.equal(result.command, null)
        assert.match(result.notice!, /tmux is not installed/)
    })

    it('falls back to a shell with a notice for an unusable name', async () => {
        const result = await resolveTmuxShellCommand('a\nb', async () => fakeExecChannel('tmux 3.3a\n'))
        assert.equal(result.command, null)
        assert.match(result.notice!, /control characters/)
    })

    it('still tries tmux when the probe is inconclusive', async () => {
        const result = await resolveTmuxShellCommand('work', async () => fakeExecChannel(null, false), 20)
        assert.deepEqual(result, { command: `tmux -u new-session -A -s 'work'`, notice: null })
    })

    it('passes the command to the channel opener and reports the fallback', async () => {
        const opened: SSHShellChannelOptions[] = []
        const notices: string[] = []
        const ssh = (stdout: string) => ({
            openShellChannel: async (options: SSHShellChannelOptions) => {
                opened.push(options)
            },
            openExecChannel: async () => fakeExecChannel(stdout),
        })

        await openShellChannelForProfile(ssh('tmux 3.3a\n'), { options: { x11: false, term: 'xterm', tmuxSession: '' } }, m => notices.push(m))
        await openShellChannelForProfile(ssh('not found\n'), { options: { x11: false, term: 'xterm', tmuxSession: 'work' } }, m => notices.push(m))
        await openShellChannelForProfile(ssh('tmux 3.3a\n'), { options: { x11: false, term: 'xterm', tmuxSession: null } }, m => notices.push(m))

        assert.deepEqual(opened, [
            { x11: false, term: 'xterm', remoteCommand: `tmux -u new-session -A -s 'main'` },
            { x11: false, term: 'xterm' },
            { x11: false, term: 'xterm' },
        ])
        assert.equal(notices.length, 1)
    })
})
