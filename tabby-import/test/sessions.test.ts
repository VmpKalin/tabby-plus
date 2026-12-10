import test from 'node:test'
import assert from 'node:assert/strict'
import { findSessions, parseLsofCwd, parsePs, parseWindowsProcesses, programName, sessionDescription, sessionTitle } from '../src/model/sessions'

const MAC_PS = `
    1     0 ??       Ss   /sbin/launchd
  817     1 ??       S    /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
 1021   817 ttys000  Ss   login
 1024  1021 ttys000  S    -zsh
 6542  1024 ttys000  S+   vim
 4909     1 ??       S    /Applications/Visual Studio Code.app/Contents/MacOS/Electron
 4975  4909 ttys006  Ss+  /bin/zsh
 4979  4909 ttys008  Ss   /bin/zsh
15228  4979 ttys008  S    bash
15229 15228 ttys008  R+   (curl)
 9000     1 ??       S    /Users/me/proj/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
 9001  9000 ??       S    /Users/me/proj/node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)
 9100  9000 ttys020  Ss+  /bin/zsh
 9200     1 ttys030  Ss+  /usr/bin/python3
`

test('program names are reduced to the bare executable', () => {
    assert.equal(programName('-zsh'), 'zsh')
    assert.equal(programName('/bin/zsh'), 'zsh')
    assert.equal(programName('(curl)'), 'curl')
    assert.equal(programName('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), 'pwsh')
})

test('ps output is parsed, including executables with spaces in the path', () => {
    const rows = parsePs(MAC_PS)
    assert.equal(rows.length, 14)
    assert.deepEqual(rows[1], { pid: 817, ppid: 1, tty: '', stat: 'S', comm: '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal' })
    assert.equal(rows[5].comm, '/Applications/Visual Studio Code.app/Contents/MacOS/Electron')
})

test('one session per terminal, with its application and foreground program', () => {
    const sessions = findSessions(parsePs(MAC_PS), [9001, 9000], 'darwin')
    assert.deepEqual(sessions, [
        { pid: 1024, tty: 'ttys000', shell: 'zsh', hostApp: 'Terminal', foreground: 'vim' },
        { pid: 4975, tty: 'ttys006', shell: 'zsh', hostApp: 'Visual Studio Code', foreground: undefined },
        { pid: 4979, tty: 'ttys008', shell: 'zsh', hostApp: 'Visual Studio Code', foreground: 'curl' },
    ])
})

test('terminals of this application are left out', () => {
    const sessions = findSessions(parsePs(MAC_PS), [9001, 9000], 'darwin')
    assert.equal(sessions.some(x => x.tty === 'ttys020'), false)
    // and without knowing its own PIDs they would be listed, which is what the filter is for
    assert.equal(findSessions(parsePs(MAC_PS), [], 'darwin').some(x => x.tty === 'ttys020'), true)
})

test('a terminal that runs no shell is not offered', () => {
    assert.equal(findSessions(parsePs(MAC_PS), [], 'darwin').some(x => x.tty === 'ttys030'), false)
})

test('Linux: the host application is the first non-wrapper ancestor', () => {
    const rows = parsePs(`
    1     0 ?        Ss   systemd
 2000     1 ?        Sl   gnome-terminal-
 2010  2000 pts/0    Ss   bash
 2050  2010 pts/0    S+   htop
 2020  2000 pts/1    Ss+  bash
`)
    assert.deepEqual(findSessions(rows, [], 'linux'), [
        { pid: 2010, tty: 'pts/0', shell: 'bash', hostApp: 'gnome-terminal-', foreground: 'htop' },
        { pid: 2020, tty: 'pts/1', shell: 'bash', hostApp: 'gnome-terminal-', foreground: undefined },
    ])
})

test('Windows: shells under a known terminal host, not services and not nested shells', () => {
    const rows = parseWindowsProcesses(JSON.stringify([
        { ProcessId: 4, ParentProcessId: 0, Name: 'System' },
        { ProcessId: 100, ParentProcessId: 4, Name: 'services.exe' },
        { ProcessId: 110, ParentProcessId: 100, Name: 'cmd.exe' },
        { ProcessId: 200, ParentProcessId: 4, Name: 'WindowsTerminal.exe' },
        { ProcessId: 210, ParentProcessId: 200, Name: 'OpenConsole.exe' },
        { ProcessId: 220, ParentProcessId: 200, Name: 'pwsh.exe' },
        { ProcessId: 230, ParentProcessId: 220, Name: 'cmd.exe' },
        { ProcessId: 300, ParentProcessId: 4, Name: 'Tabby Plus.exe' },
        { ProcessId: 310, ParentProcessId: 300, Name: 'powershell.exe' },
    ]))
    assert.deepEqual(findSessions(rows, [300], 'win32'), [
        { pid: 220, tty: '', shell: 'pwsh', hostApp: 'WindowsTerminal' },
    ])
})

test('a single process is accepted from PowerShell, and broken JSON gives nothing', () => {
    assert.equal(parseWindowsProcesses('{"ProcessId":5,"ParentProcessId":1,"Name":"cmd.exe"}').length, 1)
    assert.deepEqual(parseWindowsProcesses('not json'), [])
})

test('lsof output maps each PID to its working directory', () => {
    const map = parseLsofCwd('p1024\nfcwd\nn/Users/me/work/api\np15326\nfcwd\nn/tmp/with space\n')
    assert.equal(map.get(1024), '/Users/me/work/api')
    assert.equal(map.get(15326), '/tmp/with space')
})

test('picker lines', () => {
    const session = { pid: 1, tty: 'ttys004', shell: 'zsh', hostApp: 'iTerm2', foreground: 'vim' }
    assert.equal(sessionTitle(session, '/Users/me/work/api', '/Users/me'), 'zsh — ~/work/api')
    assert.equal(sessionTitle(session, '/Users/merlin', '/Users/me'), 'zsh — /Users/merlin')
    assert.equal(sessionTitle(session, undefined), 'zsh')
    assert.equal(sessionDescription(session), 'iTerm2 · ttys004 · running vim')
    assert.equal(sessionDescription({ ...session, foreground: undefined, hostApp: '' }), 'ttys004')
})
