import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
    TMUX_LIST_FORMAT,
    checkedCommandError,
    decodeWslOutput,
    describeTmuxSession,
    formatAge,
    isAutoRefreshPaused,
    parseTmuxListOutput,
    parseWslDistroList,
    quotePosixShellArg,
    resolveProfileTmuxSession,
    sshHostKey,
    tmuxAttachArgs,
    tmuxCheckedShellCommand,
    tmuxCreateArgs,
    tmuxKillArgs,
    tmuxListArgs,
    tmuxRenameArgs,
    tmuxShellCommand,
    validateTmuxSessionName,
    wslTmuxArgs,
} from '../src/tmux'

describe('tmux list-sessions parser', () => {
    it('parses sessions', () => {
        // Captured from tmux 3.3a on the lab host
        const result = parseTmuxListOutput([
            'TBYTMUX:1:0:1796861149:1796861149:main',
            'TBYTMUX:3:2:1796861143:1796861156:work',
            '',
        ].join('\n'))
        assert.deepEqual(result, {
            status: 'ok',
            sessions: [
                { name: 'main', windows: 1, attachedClients: 0, created: 1796861149000, lastActivity: 1796861149000 },
                { name: 'work', windows: 3, attachedClients: 2, created: 1796861143000, lastActivity: 1796861156000 },
            ],
        })
    })

    it('keeps odd names intact: spaces, unicode, quotes, shell syntax', () => {
        const result = parseTmuxListOutput([
            `TBYTMUX:1:1:1796861495:1796861496:lab é'q "x`,
            'TBYTMUX:1:0:1796861495:1796861496:-third $(id)',
            'TBYTMUX:2:0:1796861495:1796861496:日本語 セッション',
            'TBYTMUX:1:0:1796861495:1796861496:a:b',
            'TBYTMUX:1:0:1796861495:1796861496:  padded  ',
        ].join('\n'))
        assert.deepEqual(result.sessions.map(x => x.name), [
            `lab é'q "x`,
            '-third $(id)',
            '日本語 セッション',
            'a:b',
            '  padded  ',
        ])
    })

    it('ignores rc-file noise and CRLF line ends', () => {
        const result = parseTmuxListOutput('Welcome to host\r\nTBYTMUX:1:0:10:20:main\r\nlast login: yesterday\r\n')
        assert.equal(result.status, 'ok')
        assert.deepEqual(result.sessions, [{ name: 'main', windows: 1, attachedClients: 0, created: 10000, lastActivity: 20000 }])
    })

    it('skips malformed lines and tolerates missing timestamps', () => {
        const result = parseTmuxListOutput('TBYTMUX:x:0:1:1:bad\nTBYTMUX:1:0\nTBYTMUX:2:::: \nTBYTMUX:2:::ok:name\n')
        assert.deepEqual(result.sessions, [
            { name: ' ', windows: 2, attachedClients: 0, created: 0, lastActivity: 0 },
            { name: 'name', windows: 2, attachedClients: 0, created: 0, lastActivity: 0 },
        ])
    })

    it('reports zero sessions when no server is running', () => {
        // Both strings captured from tmux 3.3a: after the last session ended / before the first one
        assert.deepEqual(parseTmuxListOutput('', 'no server running on /tmp/tmux-1000/default\n'), { status: 'no-server', sessions: [] })
        assert.deepEqual(parseTmuxListOutput('', 'error connecting to /tmp/tmux-1000/default (No such file or directory)\n'), { status: 'no-server', sessions: [] })
        // With a PTY stderr arrives on stdout
        assert.equal(parseTmuxListOutput('no server running on /tmp/tmux-1000/default\r\n').status, 'no-server')
    })

    it('reports a host without tmux', () => {
        assert.equal(parseTmuxListOutput('', 'bash: line 1: tmux: command not found\n').status, 'no-tmux')
        assert.equal(parseTmuxListOutput('', 'sh: 1: tmux: not found\n').status, 'no-tmux')
        assert.equal(parseTmuxListOutput('', 'zsh:1: command not found: tmux\n').status, 'no-tmux')
        assert.equal(parseTmuxListOutput('', 'fish: Unknown command: tmux\n').status, 'no-tmux')
        assert.equal(parseTmuxListOutput('', `'tmux' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n`).status, 'no-tmux')
    })

    it('reports anything else as an error with the first line', () => {
        assert.deepEqual(parseTmuxListOutput('', '\nlost server\nmore\n'), { status: 'error', sessions: [], message: 'lost server' })
        assert.deepEqual(parseTmuxListOutput('', ''), { status: 'error', sessions: [], message: 'tmux did not answer' })
    })
})

describe('tmux session names', () => {
    it('accepts ordinary and odd names', () => {
        assert.equal(validateTmuxSessionName(' work '), 'work')
        assert.equal(validateTmuxSessionName('my session'), 'my session')
        assert.equal(validateTmuxSessionName('日本語'), '日本語')
        assert.equal(validateTmuxSessionName(`it's "q"`), `it's "q"`)
    })

    it('rewrites . and : like tmux does', () => {
        assert.equal(validateTmuxSessionName('a.b:c'), 'a_b_c')
    })

    it('rejects empty names, control characters and absurd lengths', () => {
        assert.throws(() => validateTmuxSessionName('   '), /empty/)
        assert.throws(() => validateTmuxSessionName('a\nb'), /control/)
        assert.throws(() => validateTmuxSessionName('a\x1b[0m'), /control/)
        assert.throws(() => validateTmuxSessionName('x'.repeat(201)), /too long/)
    })

    it('resolves a profile option the way tabby-ssh does', () => {
        assert.equal(resolveProfileTmuxSession(null), null)
        assert.equal(resolveProfileTmuxSession(undefined), null)
        assert.equal(resolveProfileTmuxSession(''), 'main')
        assert.equal(resolveProfileTmuxSession(' work.1 '), 'work_1')
        assert.equal(resolveProfileTmuxSession('a\nb'), null)
    })
})

describe('tmux command builders', () => {
    it('builds argv', () => {
        assert.deepEqual(tmuxListArgs(), ['-u', 'list-sessions', '-F', TMUX_LIST_FORMAT])
        assert.deepEqual(tmuxCreateArgs('work'), ['-u', 'new-session', '-d', '-s', 'work'])
        assert.deepEqual(tmuxAttachArgs('my session'), ['-u', 'new-session', '-A', '-s', 'my session'])
        assert.deepEqual(tmuxRenameArgs('old', '-new'), ['-u', 'rename-session', '-t', '=old', '--', '-new'])
        assert.deepEqual(tmuxKillArgs('work'), ['-u', 'kill-session', '-t', '=work'])
    })

    it('quotes for a POSIX shell', () => {
        assert.equal(quotePosixShellArg(`a'b`), `'a'\\''b'`)
        assert.equal(
            tmuxShellCommand(tmuxListArgs()),
            `tmux -u list-sessions -F 'TBYTMUX:#{session_windows}:#{session_attached}:#{session_created}:#{session_activity}:#{session_name}'`,
        )
        assert.equal(tmuxShellCommand(tmuxCreateArgs('work')), 'tmux -u new-session -d -s work')
        assert.equal(tmuxShellCommand(tmuxKillArgs('work')), `tmux -u kill-session -t '=work'`)
        assert.equal(tmuxShellCommand(tmuxAttachArgs('')), `tmux -u new-session -A -s ''`)
    })

    it('leaves no way out of the quotes', () => {
        const evil = `x'; rm -rf ~; echo '$(id)\`id\` && "`
        assert.equal(
            tmuxShellCommand(tmuxKillArgs(evil)),
            `tmux -u kill-session -t '=x'\\''; rm -rf ~; echo '\\''$(id)\`id\` && "'`,
        )
        assert.equal(
            tmuxShellCommand(tmuxRenameArgs('a b', '-n $HOME')),
            `tmux -u rename-session -t '=a b' -- '-n $HOME'`,
        )
    })

    it('wraps tmux for WSL without a shell', () => {
        assert.deepEqual(wslTmuxArgs('Ubuntu-22.04', tmuxKillArgs('my session')), [
            '-d', 'Ubuntu-22.04', '--exec', 'tmux', '-u', 'kill-session', '-t', '=my session',
        ])
    })
})

describe('WSL distro list', () => {
    const utf16 = (text: string, bom = false) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')])

    it('parses UTF-16LE output of wsl.exe', () => {
        assert.deepEqual(parseWslDistroList(utf16('Ubuntu\r\nDebian\r\nUbuntu-22.04\r\n')), ['Ubuntu', 'Debian', 'Ubuntu-22.04'])
        assert.deepEqual(parseWslDistroList(utf16('Ubuntu\r\n', true)), ['Ubuntu'])
    })

    it('parses UTF-8 output (WSL_UTF8=1)', () => {
        assert.deepEqual(parseWslDistroList(Buffer.from('Ubuntu\nAlpine\n')), ['Ubuntu', 'Alpine'])
    })

    it('drops Docker Desktop distros, duplicates, blank lines and messages', () => {
        assert.deepEqual(parseWslDistroList(utf16('Ubuntu\r\ndocker-desktop\r\ndocker-desktop-data\r\n\r\nUbuntu\r\n')), ['Ubuntu'])
        assert.deepEqual(parseWslDistroList(utf16('There are no running distributions.\r\n')), [])
        assert.deepEqual(parseWslDistroList(utf16('Windows Subsystem for Linux has no installed distributions.\r\nUse \'wsl.exe --list --online\' to list available distributions\r\n')), [])
        assert.deepEqual(parseWslDistroList(new Uint8Array(0)), [])
    })

    it('decodes a subarray view correctly', () => {
        const whole = Buffer.concat([Buffer.from('xx'), utf16('Debian\r\n')])
        assert.deepEqual(parseWslDistroList(whole.subarray(2)), ['Debian'])
    })

    it('keeps UTF-8 from tmux inside WSL as it is', () => {
        assert.equal(decodeWslOutput(Buffer.from('TBYTMUX:1:0:1:1:日本語\n')), 'TBYTMUX:1:0:1:1:日本語\n')
        assert.equal(decodeWslOutput(utf16('There is no distribution with the supplied name.\r\n')), 'There is no distribution with the supplied name.\r\n')
    })
})

describe('host identity and labels', () => {
    it('identifies an account on a machine, not a profile', () => {
        assert.equal(sshHostKey({ user: 'dev', host: ' Example.COM ', port: 22 }), 'dev@example.com:22')
        assert.equal(sshHostKey({ user: 'dev', host: 'example.com' }), 'dev@example.com:22')
        assert.notEqual(sshHostKey({ user: 'dev', host: 'example.com', port: 2222 }), sshHostKey({ user: 'dev', host: 'example.com' }))
        assert.notEqual(sshHostKey({ user: 'ops', host: 'example.com' }), sshHostKey({ user: 'dev', host: 'example.com' }))
        assert.equal(sshHostKey({ user: 'dev', host: '10.0.0.5', jumpHost: 'jump-a' }), 'dev@10.0.0.5:22 via jump-a')
    })

    it('describes a session', () => {
        const base = { name: 'x', created: 0, lastActivity: 0 }
        assert.equal(describeTmuxSession({ ...base, windows: 1, attachedClients: 0 }), '1 window, detached')
        assert.equal(describeTmuxSession({ ...base, windows: 4, attachedClients: 2 }), '4 windows, attached')
    })

    it('formats activity age', () => {
        const now = 1_000_000_000
        assert.equal(formatAge(now - 5_000, now), 'active just now')
        assert.equal(formatAge(now - 5 * 60_000, now), 'active 5 min ago')
        assert.equal(formatAge(now - 3 * 3_600_000, now), 'active 3 h ago')
        assert.equal(formatAge(now - 2 * 86_400_000, now), 'active 2 d ago')
        assert.equal(formatAge(now + 60_000, now), 'active just now')
    })
})

describe('host identity with proxies', () => {
    const base = { user: 'dev', host: '10.0.0.5' }

    it('tells apart the same address reached through different proxies', () => {
        const keys = [
            sshHostKey(base),
            sshHostKey({ ...base, jumpHost: 'jump-a' }),
            sshHostKey({ ...base, proxyCommand: 'nc -x a:1080 %h %p' }),
            sshHostKey({ ...base, proxyCommand: 'nc -x b:1080 %h %p' }),
            sshHostKey({ ...base, socksProxyHost: 'proxy-a', socksProxyPort: 1080 }),
            sshHostKey({ ...base, socksProxyHost: 'proxy-b', socksProxyPort: 1080 }),
            sshHostKey({ ...base, socksProxyHost: 'proxy-a', socksProxyPort: 1081 }),
            sshHostKey({ ...base, httpProxyHost: 'proxy-a', httpProxyPort: 3128 }),
            sshHostKey({ ...base, httpProxyHost: 'proxy-a', httpProxyPort: 8080 }),
        ]
        assert.equal(new Set(keys).size, keys.length)
    })

    it('ignores unset proxy options', () => {
        assert.equal(sshHostKey({ ...base, jumpHost: null, proxyCommand: null, socksProxyHost: null, httpProxyHost: null, socksProxyPort: 1080 }), 'dev@10.0.0.5:22')
        assert.equal(sshHostKey({ ...base, proxyCommand: '  ' }), 'dev@10.0.0.5:22')
    })
})

describe('commands that print nothing on success', () => {
    it('asks the remote shell for a marker after success', () => {
        assert.equal(tmuxCheckedShellCommand(tmuxKillArgs('a b')), `tmux -u kill-session -t '=a b' && echo TBYTMUXDONE`)
    })

    it('takes the marker as success whatever an rc file printed', () => {
        assert.equal(checkedCommandError({ stdout: 'Welcome to host!\nTBYTMUXDONE\n', stderr: 'motd: 3 updates\n' }), null)
        assert.equal(checkedCommandError({ stdout: 'TBYTMUXDONE\r\n', stderr: '' }), null)
    })

    it('reports the first line when the marker is missing', () => {
        assert.equal(checkedCommandError({ stdout: '', stderr: "can't find session: x\n" }), "can't find session: x")
        assert.equal(checkedCommandError({ stdout: 'Welcome\n', stderr: '' }), 'Welcome')
        assert.equal(checkedCommandError({ stdout: '', stderr: '' }), 'tmux did not confirm the command')
        // Printed by something else, not on a line of its own
        assert.notEqual(checkedCommandError({ stdout: 'echo TBYTMUXDONE failed\n', stderr: '' }), null)
    })

    it('goes by the exit status where there is one', () => {
        assert.equal(checkedCommandError({ stdout: 'noise\n', stderr: '', exitCode: 0 }), null)
        assert.equal(checkedCommandError({ stdout: '', stderr: 'duplicate session: main\n', exitCode: 1 }), 'duplicate session: main')
        assert.equal(checkedCommandError({ stdout: '', stderr: '', exitCode: 1 }), 'tmux failed (exit status 1)')
        // A marker does not override a failed exit status
        assert.notEqual(checkedCommandError({ stdout: 'TBYTMUXDONE\n', stderr: '', exitCode: 1 }), null)
    })
})

describe('hosts left alone by the automatic refresh', () => {
    it('pauses SSH hosts without tmux or with an error only', () => {
        assert.ok(isAutoRefreshPaused('ssh', 'no-tmux'))
        assert.ok(isAutoRefreshPaused('ssh', 'error'))
        assert.ok(!isAutoRefreshPaused('ssh', 'ok'))
        assert.ok(!isAutoRefreshPaused('ssh', 'no-server'))
        assert.ok(!isAutoRefreshPaused('wsl', 'no-tmux'))
        assert.ok(!isAutoRefreshPaused('local', 'error'))
    })
})
