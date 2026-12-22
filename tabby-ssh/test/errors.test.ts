import assert from 'node:assert/strict'
import test from 'node:test'
import {
    SSHConnectionError, describeSSHError, formatSSHError, isTransientSSHError, shouldRetryWithoutMultiplexing, tagSSHError,
} from '../src/session/errors.ts'

// The strings below were captured from the native russh module (0.1.38) against the lab in
// test-env/ on macOS, by connecting to closed ports, wrong accounts and broken keys.
// Windows and Linux variants of the OS texts are from the respective system error tables.
const napi = (message: string) => Object.assign(new Error(message), { code: 'GenericFailure' })
const ctx = { host: 'db1.example.com', port: 22 }

test('connection refused', () => {
    for (const raw of [
        'Connection refused (os error 61)',
        'Connection refused (os error 111)',
        'No connection could be made because the target machine actively refused it. (os error 10061)',
    ]) {
        const f = describeSSHError(napi(raw), ctx)
        assert.equal(f.kind, 'refused')
        assert.equal(f.message, 'Connection refused by db1.example.com')
        assert.match(f.hint!, /port 22/)
        assert.equal(f.detail, raw)
        assert.equal(f.retryable, true)
    }
    assert.equal(describeSSHError(napi('Connection refused (os error 61)'), { host: 'h', port: 2222 }).message, 'Connection refused by h:2222')
})

test('DNS failure', () => {
    for (const raw of [
        'failed to lookup address information: nodename nor servname provided, or not known',
        'failed to lookup address information: Name or service not known',
        'failed to lookup address information: Temporary failure in name resolution',
        'No such host is known. (os error 11001)',
        'getaddrinfo ENOTFOUND db1.example.com',
    ]) {
        const f = describeSSHError(napi(raw), ctx)
        assert.equal(f.kind, 'dns', raw)
        assert.equal(f.message, 'Could not find host db1.example.com')
        assert.equal(f.detail, raw)
    }
    assert.equal(describeSSHError(Object.assign(new Error('getaddrinfo failed'), { code: 'ENOTFOUND' }), ctx).kind, 'dns')
})

test('timeouts say how long was waited', () => {
    const typed = new SSHConnectionError('Connection timeout', { kind: 'timeout', context: { ...ctx, timeoutSeconds: 20 } })
    const f = describeSSHError(typed)
    assert.equal(f.kind, 'timeout')
    assert.equal(f.message, 'Connection to db1.example.com timed out after 20 s')
    assert.equal(f.detail, null)
    assert.equal(f.retryable, true)

    assert.equal(describeSSHError(napi('Connection timeout'), ctx).kind, 'timeout')
    assert.equal(describeSSHError(napi('Operation timed out (os error 60)'), ctx).kind, 'timeout')
    assert.equal(describeSSHError(napi('Connection timed out (os error 110)'), ctx).kind, 'timeout')
    assert.equal(describeSSHError(napi('A connection attempt failed because the connected party did not properly respond after a period of time, or established connection failed because connected host has failed to respond. (os error 10060)'), ctx).kind, 'timeout')
})

test('network and host unreachable', () => {
    assert.equal(describeSSHError(napi('Network is unreachable (os error 51)'), ctx).kind, 'network-unreachable')
    assert.equal(describeSSHError(napi('A socket operation was attempted to an unreachable network. (os error 10051)'), ctx).kind, 'network-unreachable')
    assert.equal(describeSSHError(napi('No route to host (os error 113)'), ctx).kind, 'host-unreachable')
    assert.equal(describeSSHError(napi('A socket operation was attempted to an unreachable host. (os error 10065)'), ctx).kind, 'host-unreachable')
})

test('reset or closed during the handshake', () => {
    const reset = describeSSHError(napi('IO(Os { code: 54, kind: ConnectionReset, message: "Connection reset by peer" })'), ctx)
    assert.equal(reset.kind, 'connection-lost')
    assert.equal(reset.message, 'The connection to db1.example.com was reset')
    assert.equal(describeSSHError(napi('An existing connection was forcibly closed by the remote host. (os error 10054)'), ctx).kind, 'connection-lost')

    // What russh reports when the peer is not an SSH server, or a proxy command exits
    const closed = describeSSHError(napi('Disconnect'), ctx)
    assert.equal(closed.kind, 'handshake-closed')
    assert.equal(closed.message, 'Db1.example.com closed the connection before the SSH handshake completed')
    assert.equal(closed.detail, 'Disconnect')
})

test('server drops the connection during authentication', () => {
    // After too many failed attempts OpenSSH disconnects and the next request fails with SendError
    const f = describeSSHError(tagSSHError(napi('SendError'), { ...ctx, stage: 'auth' }))
    assert.equal(f.kind, 'connection-lost')
    assert.match(f.message, /closed the connection during authentication/)
    assert.match(f.hint!, /too many failed attempts/)

    const typed = new SSHConnectionError('Server disconnected during authentication', { kind: 'connection-lost', context: { ...ctx, stage: 'auth' } })
    assert.match(describeSSHError(typed).message, /closed the connection during authentication/)
})

test('algorithm negotiation failure names the kind and both lists', () => {
    const raw = 'NoCommonAlgo { kind: Kex, ours: ["diffie-hellman-group1-sha1"], theirs: ["curve25519-sha256", "ecdh-sha2-nistp256"] }'
    const f = describeSSHError(napi(raw), ctx)
    assert.equal(f.kind, 'algorithm-mismatch')
    assert.equal(f.message, 'No common key exchange algorithm with db1.example.com')
    assert.match(f.hint!, /Server offers: curve25519-sha256, ecdh-sha2-nistp256\./)
    assert.match(f.hint!, /Enabled here: diffie-hellman-group1-sha1\./)
    assert.equal(f.detail, raw)
    assert.equal(f.retryable, false)

    const cipher = describeSSHError(napi('NoCommonAlgo { kind: Cipher, ours: [], theirs: ["aes128-ctr"] }'), ctx)
    assert.equal(cipher.message, 'No common cipher with db1.example.com')
    assert.match(cipher.hint!, /Enabled here: none\./)
    assert.match(describeSSHError(napi('NoCommonAlgo { kind: Key, ours: ["ssh-dss"], theirs: ["ssh-ed25519"] }'), ctx).message, /host key algorithm/)
    assert.match(describeSSHError(napi('NoCommonAlgo { kind: Mac, ours: [], theirs: ["hmac-sha1"] }'), ctx).message, /MAC algorithm/)
})

test('rejected host key is never transient and keeps the checker\'s explanation', () => {
    const plain = describeSSHError(napi('UnknownKey'), ctx)
    assert.equal(plain.kind, 'host-key-rejected')
    assert.equal(plain.retryable, false)
    // One line: the host key dialog already explained the reason. The raw text stays as detail.
    assert.equal(plain.message, 'Host key of db1.example.com was not accepted — connection aborted')
    assert.equal(plain.hint, null)
    assert.equal(plain.detail, 'UnknownKey')
    assert.equal(shouldRetryWithoutMultiplexing(plain.kind, true), false)

    const explained = describeSSHError(tagSSHError(new Error('Host key for db1 has changed'), ctx, 'host-key-rejected'))
    assert.equal(explained.kind, 'host-key-rejected')
    assert.equal(explained.message, 'Host key for db1 has changed')
})

test('authentication failure lists what was tried and what the server accepts', () => {
    const error = new SSHConnectionError('Authentication rejected', {
        kind: 'auth-failed',
        context: { ...ctx, user: 'deploy', triedMethods: ['key ~/.ssh/id_ed25519', 'password'], serverMethods: ['publickey', 'password'] },
    })
    const f = describeSSHError(error)
    assert.equal(f.kind, 'auth-failed')
    assert.equal(f.message, 'Authentication failed for deploy@db1.example.com')
    assert.match(f.hint!, /Tried: key ~\/\.ssh\/id_ed25519, password\./)
    assert.match(f.hint!, /The server accepts: publickey,password\./)
    assert.equal(f.detail, null)
    assert.equal(f.retryable, false)

    const nothing = describeSSHError(new SSHConnectionError('Authentication rejected', { kind: 'auth-failed', context: { ...ctx, serverMethods: ['publickey'] } }))
    assert.match(nothing.hint!, /No usable authentication method was available\. The server accepts: publickey\./)

    const cancelled = describeSSHError(new SSHConnectionError('Authentication rejected', { kind: 'auth-cancelled', context: ctx }))
    assert.equal(cancelled.kind, 'auth-cancelled')
    assert.equal(cancelled.message, 'Authentication for db1.example.com was cancelled')
    assert.equal(cancelled.retryable, false)
})

test('private key problems', () => {
    const key = { stage: 'key' as const, keyName: 'C:\\Users\\me\\.ssh\\id_rsa' }
    assert.equal(describeSSHError(napi('Keys(KeyIsEncrypted)'), key).kind, 'key-encrypted')
    assert.equal(describeSSHError(napi('Keys(SshKey(Ppk(Encrypted)))'), key).kind, 'key-encrypted')

    const wrong = describeSSHError(napi('Keys(SshKey(Crypto))'), key)
    assert.equal(wrong.kind, 'key-wrong-passphrase')
    assert.equal(wrong.message, 'Could not unlock private key C:\\Users\\me\\.ssh\\id_rsa: wrong passphrase')
    assert.equal(wrong.detail, 'Keys(SshKey(Crypto))')
    assert.equal(describeSSHError(new Error('Crypto'), key).kind, 'key-wrong-passphrase')
    assert.equal(describeSSHError(napi('Keys(SshKey(Ppk(IncorrectMac)))'), key).kind, 'key-wrong-passphrase')

    // A .pub file, an empty file, random text and a DSA key all produce this
    const notAKey = describeSSHError(napi('Keys(CouldNotReadKey)'), key)
    assert.equal(notAKey.kind, 'key-invalid')
    assert.match(notAKey.hint!, /not the \.pub file/)

    assert.equal(describeSSHError(napi('Keys(Decode(DecodeError { position: 160, kind: Length }))'), key).kind, 'key-invalid')
    assert.equal(describeSSHError(napi('Keys(Pkcs1(Asn1(Error { kind: TagUnknown { byte: 0 }, position: Some(Length(1)) })))'), key).kind, 'key-invalid')
    assert.equal(describeSSHError(napi('Keys(UnsupportedKeyType { key_type_string: "ssh-dss", key_type_raw: [] })'), key).kind, 'key-unsupported')
    assert.equal(describeSSHError(napi('Keys(SshKey(Ppk(UnsupportedKdf("argon2x"))))'), key).kind, 'key-unsupported')

    const missing = describeSSHError(Object.assign(new Error('ENOENT: no such file or directory, open \'C:\\Users\\me\\.ssh\\id_rsa\''), { code: 'ENOENT' }), key)
    assert.equal(missing.kind, 'key-not-found')
    assert.equal(missing.message, 'Private key file C:\\Users\\me\\.ssh\\id_rsa was not found')

    assert.equal(describeSSHError(new Error('Passphrase prompt cancelled'), key).kind, 'cancelled')
    // Key errors are recognised without the stage as well
    assert.equal(describeSSHError('Error: Keys(KeyIsEncrypted)').kind, 'key-encrypted')
})

test('agent not available', () => {
    const f = describeSSHError(napi('IO(Os { code: 2, kind: NotFound, message: "No such file or directory" })'), { stage: 'agent' })
    assert.equal(f.kind, 'agent-unavailable')
    assert.equal(f.message, 'Could not use the SSH agent')
    assert.match(f.hint!, /No SSH agent is running/)
    assert.match(f.detail!, /NotFound/)
})

test('proxy failures', () => {
    assert.equal(describeSSHError(napi('ProxyServerUnreachable'), ctx).kind, 'proxy-failed')
    const missing = describeSSHError(tagSSHError(napi('No such file or directory (os error 2)'), { ...ctx, stage: 'connect' }))
    assert.equal(missing.kind, 'proxy-failed')
    assert.match(missing.message, /proxy command could not be started/)
    assert.equal(describeSSHError(new Error('Proxy command contains shell operators, which are not supported'), ctx).kind, 'config')
})

test('jump host failures say which hop failed', () => {
    // Failure while connecting to the jump host itself
    const hop = tagSSHError(tagSSHError(napi('Connection refused (os error 61)'), { host: 'bastion.example.com', port: 22, stage: 'connect' }), { hop: 'Bastion' })
    const f = describeSSHError(hop)
    assert.equal(f.kind, 'refused')
    assert.equal(f.message, 'Jump host "Bastion": connection refused by bastion.example.com')

    // The jump host is fine but cannot reach the target
    const tunnel = describeSSHError(tagSSHError(napi('ChannelOpenFailure(ConnectFailed)'), { stage: 'jump-tunnel', hop: 'Bastion', host: 'db1.internal', port: 22 }))
    assert.equal(tunnel.kind, 'jump-tunnel-failed')
    assert.equal(tunnel.message, 'Jump host "Bastion": the jump host could not connect to db1.internal')
    assert.equal(tunnel.detail, 'ChannelOpenFailure(ConnectFailed)')

    const prohibited = describeSSHError(tagSSHError(napi('ChannelOpenFailure(AdministrativelyProhibited)'), { stage: 'jump-tunnel', hop: 'Bastion', host: 'db1.internal' }))
    assert.equal(prohibited.kind, 'forward-denied')
    assert.equal(prohibited.retryable, false)

    // The innermost hop wins in a chain
    const inner = tagSSHError(napi('UnknownKey'), { hop: 'Second hop', host: 'jump2' })
    assert.match(describeSSHError(tagSSHError(inner, { hop: 'First hop' })).message, /^Jump host "Second hop": /)

    const authOnHop = new SSHConnectionError('Authentication rejected', { kind: 'auth-failed', context: { host: 'bastion', user: 'jumper', triedMethods: ['agent'] } })
    assert.equal(describeSSHError(tagSSHError(authOnHop, { hop: 'Bastion' })).message, 'Jump host "Bastion": authentication failed for jumper@bastion')
})

test('the server refusing another session is recognised as such', () => {
    // OpenSSH answers a session channel beyond MaxSessions with the same code as a failed direct-tcpip
    const f = describeSSHError(new Error('Remote rejected opening a shell channel: Error: ChannelOpenFailure(ConnectFailed)'), { ...ctx, stage: 'shell' })
    assert.equal(f.kind, 'session-channel-rejected')
    assert.match(f.hint!, /MaxSessions/)
})

test('local port forward failures', () => {
    const local = { stage: 'forward-local' as const, bindHost: '127.0.0.1', bindPort: 8080 }
    const inUse = describeSSHError(Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:8080'), { code: 'EADDRINUSE' }), local)
    assert.equal(inUse.kind, 'port-in-use')
    assert.equal(inUse.message, 'Local port 8080 is already in use by another program')
    assert.equal(inUse.detail, 'listen EADDRINUSE: address already in use 127.0.0.1:8080')
    assert.equal(formatSSHError(inUse), 'Local port 8080 is already in use by another program. Close the program that uses it, or choose a different local port. (listen EADDRINUSE: address already in use 127.0.0.1:8080)')
    // Without the code property, from the text alone
    assert.equal(describeSSHError('Error: listen EADDRINUSE: address already in use :::8080', local).kind, 'port-in-use')

    const privileged = describeSSHError(Object.assign(new Error('listen EACCES: permission denied 0.0.0.0:80'), { code: 'EACCES' }), { ...local, bindHost: '0.0.0.0', bindPort: 80 })
    assert.equal(privileged.kind, 'port-privileged')
    assert.equal(privileged.message, 'Not allowed to listen on local port 80 on 0.0.0.0')
    assert.match(privileged.hint!, /below 1024 need administrator rights/)
    const blocked = describeSSHError(Object.assign(new Error('listen EACCES: permission denied 127.0.0.1:50000'), { code: 'EACCES' }), { ...local, bindPort: 50000 })
    assert.match(blocked.hint!, /security policy/)

    const noAddress = describeSSHError(Object.assign(new Error('listen EADDRNOTAVAIL: address not available 10.9.9.9:8080'), { code: 'EADDRNOTAVAIL' }), { ...local, bindHost: '10.9.9.9' })
    assert.equal(noAddress.kind, 'address-unavailable')
    assert.equal(noAddress.message, 'The local address 10.9.9.9 does not exist on this computer')
})

test('remote port forward failures', () => {
    const f = describeSSHError(napi('RequestDenied'), { stage: 'forward-remote', bindHost: '127.0.0.1', bindPort: 22 })
    assert.equal(f.kind, 'forward-denied')
    assert.equal(f.message, 'The server refused to listen on 127.0.0.1:22')
    assert.match(f.hint!, /already be in use on the server/)

    const target = describeSSHError(napi('ChannelOpenFailure(ConnectFailed)'), { stage: 'forward-connection', host: '10.0.0.5', port: 5432 })
    assert.equal(target.kind, 'forward-connect-failed')
    assert.equal(target.message, 'The server could not connect to 10.0.0.5:5432')
})

test('unknown errors keep their original text', () => {
    const f = describeSSHError(napi('Something(Nobody { has: "seen" })'), ctx)
    assert.equal(f.kind, 'unknown')
    assert.equal(f.message, 'Something(Nobody { has: "seen" })')
    assert.equal(f.hint, null)
    assert.equal(f.detail, null)
    assert.equal(formatSSHError(f), 'Something(Nobody { has: "seen" }).')

    assert.equal(describeSSHError(undefined).message, 'Unknown error')
    assert.equal(describeSSHError(null).kind, 'unknown')
    assert.equal(describeSSHError({ toString: () => 'Error: odd object' }).message, 'odd object')
    assert.equal(describeSSHError('jump host "x" not found in your config').kind, 'config')
})

test('only failures a shared connection can cause are retried without multiplexing', () => {
    // Nothing was shared: a second attempt would be identical
    assert.equal(shouldRetryWithoutMultiplexing('session-channel-rejected', false), false)
    assert.equal(shouldRetryWithoutMultiplexing('connection-lost', false), false)

    assert.equal(shouldRetryWithoutMultiplexing('session-channel-rejected', true), true)
    assert.equal(shouldRetryWithoutMultiplexing('connection-lost', true), true)
    assert.equal(shouldRetryWithoutMultiplexing('unknown', true), true)

    for (const kind of ['auth-failed', 'auth-cancelled', 'host-key-rejected', 'cancelled', 'dns', 'refused', 'timeout',
        'network-unreachable', 'host-unreachable', 'algorithm-mismatch', 'key-invalid', 'jump-tunnel-failed', 'config'] as const) {
        assert.equal(shouldRetryWithoutMultiplexing(kind, true), false, kind)
    }
})

test('transient kinds are the ones worth retrying automatically', () => {
    for (const kind of ['dns', 'refused', 'timeout', 'network-unreachable', 'host-unreachable', 'connection-lost', 'handshake-closed', 'jump-tunnel-failed'] as const) {
        assert.equal(isTransientSSHError(kind), true, kind)
    }
    for (const kind of ['auth-failed', 'auth-cancelled', 'host-key-rejected', 'key-invalid', 'algorithm-mismatch', 'config', 'unknown', 'session-channel-rejected'] as const) {
        assert.equal(isTransientSSHError(kind), false, kind)
    }
})

test('messages never echo context that was not given', () => {
    const f = describeSSHError(napi('Connection refused (os error 61)'))
    assert.equal(f.message, 'Connection refused by the server')
    assert.doesNotMatch(formatSSHError(f), /undefined|null/)
    assert.doesNotMatch(formatSSHError(describeSSHError(napi('RequestDenied'), { stage: 'forward-remote' })), /undefined|null/)
    assert.doesNotMatch(formatSSHError(describeSSHError(Object.assign(new Error('x'), { code: 'EADDRINUSE' }), { stage: 'forward-local' })), /undefined|null/)
})

test('a proxy command that ended is named as the cause', () => {
    const at = { stage: 'connect' as const, host: '10.0.0.1', proxyCommand: true }
    const refused = describeSSHError(new Error('Disconnect'), { ...at, proxyExit: { code: 255, signal: null, needsUser: true } })
    assert.match(refused.message, /proxy command ended with code 255/)
    assert.match(refused.hint ?? '', /ssh-add/)
    assert.equal(refused.retryable, false)
    const down = describeSSHError(new Error('Disconnect'), { ...at, proxyExit: { code: 1, signal: null, needsUser: false } })
    assert.equal(down.kind, 'proxy-failed')
    assert.equal(down.retryable, true)
    assert.match(describeSSHError(new Error('Connection timed out'), at).hint ?? '', /proxy command is running/)
    assert.doesNotMatch(describeSSHError(new Error('Disconnect'), { stage: 'connect', host: 'a' }).hint ?? '', /proxy command/)
})
