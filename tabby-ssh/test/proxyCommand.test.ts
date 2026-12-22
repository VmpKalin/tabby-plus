import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect } from 'node:net'
import { test } from 'node:test'
import { ProxyCommand, cleanProxyOutput, isLoginProblem, withoutEmptyPasswords } from '../src/session/proxyCommand.ts'

const node = (script: string, onLine: (line: string) => void = () => null) => ProxyCommand.start(process.execPath, ['-e', script], onLine)

function open (proxy: ProxyCommand) {
    const [host, port] = proxy.address.split(':')
    const socket = connect(Number(port), host)
    socket.on('error', () => null)
    return socket
}

function alive (pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test('data passes both ways', async () => {
    const proxy = await node('process.stdin.pipe(process.stdout)')
    const socket = open(proxy)
    socket.write('hello')
    const [data] = await once(socket, 'data')
    assert.equal(String(data), 'hello')
    socket.destroy()
    assert.ok(await proxy.whenExited(5000), 'the command ends with the connection')
})

test('a command that ends closes the connection at once, whether before or after it was opened', { timeout: 20000 }, async () => {
    for (const late of [false, true]) {
        const lines: string[] = []
        const proxy = await node('process.stderr.write("Permission denied (publickey)."); process.exitCode = 255', l => lines.push(l))
        if (late) {
            await proxy.whenExited(5000)
        }
        const socket = open(proxy)
        socket.resume()
        await once(socket, 'close')
        assert.deepEqual(await proxy.whenExited(5000), { code: 255, signal: null, needsUser: true })
        assert.deepEqual(lines, ['Permission denied (publickey).'])
    }
})

test('output written just before the end still arrives', async () => {
    const proxy = await node('process.stdin.once("data", () => { process.stdin.destroy(); process.stdout.write("x".repeat(300000)) })')
    const socket = open(proxy)
    socket.write('go')
    let size = 0
    socket.on('data', data => { size += data.length })
    await once(socket, 'close')
    assert.equal(size, 300000)
})

test('stop() leaves no process behind, connected or not', async () => {
    for (const connected of [false, true]) {
        const proxy = await node('setInterval(() => null, 1000)')
        const pid = (proxy as any).child.pid as number
        if (connected) {
            await once(open(proxy), 'connect')
        }
        proxy.stop()
        assert.ok(await proxy.whenExited(5000))
        assert.equal(alive(pid), false)
    }
})

test('a program that does not exist is an error', async () => {
    await assert.rejects(ProxyCommand.start('no-such-program-here', [], () => null), { code: 'ENOENT' })
})

test('error output cannot control the terminal and is muted on request', async () => {
    assert.equal(cleanProxyOutput('\x1b[31mred\x1b[0m\x07\x1b]0;t\x07'), 'red]0;t')
    assert.equal(isLoginProblem('Host key verification failed.'), true)
    assert.equal(isLoginProblem('Connection refused'), false)
    const lines: string[] = []
    const proxy = await node('setTimeout(() => console.error("late"), 150)', l => lines.push(l))
    proxy.mute()
    await proxy.whenExited(5000)
    proxy.stop()
    assert.deepEqual(lines, [])
})

test('ssh is told not to send empty passwords', () => {
    const off = ['-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no']
    for (const program of ['ssh', '/usr/bin/ssh', 'C:\\Windows\\System32\\OpenSSH\\ssh.exe']) {
        assert.deepEqual(withoutEmptyPasswords(program, ['-W', 'a:22', 'b'], {}), [...off, '-W', 'a:22', 'b'])
    }
    assert.deepEqual(withoutEmptyPasswords('ssh', ['b'], { SSH_ASKPASS: '/bin/askpass' }), ['b'])
    assert.deepEqual(withoutEmptyPasswords('sshpass', ['ssh', 'b'], {}), ['ssh', 'b'])
    assert.deepEqual(withoutEmptyPasswords('nc', ['b', '22'], {}), ['b', '22'])
})
