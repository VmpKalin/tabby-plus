import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_SSH_TERMINAL_TYPE, buildInitialDirectoryCommand, openShellChannelForProfile, requestShellPTY } from '../src/session/shellChannel.ts'
import type { SSHShellChannelOptions } from '../src/session/shellChannel.ts'

class SharedSSHSessionAdapter {
    readonly channelOptions: SSHShellChannelOptions[] = []
    readonly requestedTerms: string[] = []

    async openShellChannel (options: SSHShellChannelOptions): Promise<void> {
        this.channelOptions.push(options)
        await requestShellPTY({
            requestPTY: async term => {
                this.requestedTerms.push(term)
            },
        }, options)
    }
}

describe('shared SSH session shell channels', () => {
    it('uses each shell profile TERM and applies the blank fallback', async () => {
        const sharedSession = new SharedSSHSessionAdapter()

        await openShellChannelForProfile(sharedSession, { options: { x11: false, term: '  vt100  ' } })
        await openShellChannelForProfile(sharedSession, { options: { x11: true, term: 'xterm' } })
        await openShellChannelForProfile(sharedSession, { options: { x11: false, term: '   ' } })

        assert.deepEqual(sharedSession.channelOptions, [
            { x11: false, term: '  vt100  ' },
            { x11: true, term: 'xterm' },
            { x11: false, term: '   ' },
        ])
        assert.deepEqual(sharedSession.requestedTerms, [
            'vt100',
            'xterm',
            'xterm-256color',
        ])
    })

    it('falls back for a malformed persisted TERM value', async () => {
        const sharedSession = new SharedSSHSessionAdapter()
        const profile = { options: { x11: false, term: 256 } } as unknown as Parameters<typeof openShellChannelForProfile>[1]

        await openShellChannelForProfile(sharedSession, profile)

        assert.deepEqual(sharedSession.requestedTerms, [DEFAULT_SSH_TERMINAL_TYPE])
    })
})

describe('initial directory of a new shell', () => {
    it('is typed as one quoted word', () => {
        assert.equal(buildInitialDirectoryCommand('/srv/app'), ` cd -- '/srv/app'\n`)
        assert.equal(buildInitialDirectoryCommand(`/tmp/it's; $(id) \`id\``), ` cd -- '/tmp/it'\\''s; $(id) \`id\`'\n`)
        assert.equal(buildInitialDirectoryCommand('/tmp/caf\u00e9'), ` cd -- '/tmp/caf\u00e9'\n`)
    })

    it('is refused when it contains a control character', () => {
        // The remote terminal acts on these before the shell parses the quotes
        for (const dir of ['/tmp/x\x03id\n', '/tmp/x\nid', '/tmp/x\rid', '\x15id', '/tmp/\x00', '/tmp/\x1b[A', '/tmp/\x7f', '\t']) {
            assert.equal(buildInitialDirectoryCommand(dir), null, JSON.stringify(dir))
        }
    })

    it('is refused when it is not a non-empty string', () => {
        assert.equal(buildInitialDirectoryCommand(''), null)
        assert.equal(buildInitialDirectoryCommand(null), null)
        assert.equal(buildInitialDirectoryCommand(42), null)
    })
})
