import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    checkHostKey,
    fingerprintSHA256,
    formatKnownHostsLine,
    keyTypeFromBlob,
    knownHostKeyTypes,
    knownHostsHostToken,
    lineMatchesHostToken,
    matchWildcard,
    parseKnownHosts,
    preferKnownHostKeyAlgorithms,
    removeLines,
    textToAppend,
} from '../src/knownHosts/knownHostsFormat.ts'
import {
    appendToKnownHostsFile,
    readKnownHostsFile,
    resolveUserKnownHostsPath,
    rewriteKnownHostsFile,
    systemKnownHostsPath,
} from '../src/knownHosts/knownHostsStore.ts'
import { HostKeyDecisionCache } from '../src/knownHosts/decisionCache.ts'

const HOSTKEYS = fileURLToPath(new URL('../../test-env/hostkeys/', import.meta.url))

/** "type base64" of a lab host key */
function labKey (name: string): string {
    return fs.readFileSync(path.join(HOSTKEYS, `${name}.pub`), 'utf8').split(' ').slice(0, 2).join(' ')
}
function blobOf (key: string): Buffer {
    return Buffer.from(key.split(' ')[1], 'base64')
}

const KEYONLY = labKey('keyonly')
const ROTATED = labKey('keyonly_rotated')
const JUMP = labKey('jump')
// Generated once with `ssh-keygen -t rsa` / `-t ecdsa`; public halves only
const RSA = 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDpzoDN1+z9QhR5x9TbYOa2fy94w8ZK1epyZFLf6x8A3hr8EpMcAsbgiX+WoO7VSinjZ0DCw4WBR01RN4rJLDmcDNBBizHavPMePGWBuci3Sm1+Re6M+LRmna2DmeSjKzXsDNZk9sh0IyGnvtyWofcwDRumdVq6RvNh0QejgToKPDh34U/ettAk4N15BIUbGHt0cunoSrHESCc2v0c0RRxNv0KWkCLhUS3ERSAN0+7LYWQ8xVBJw/cB2SaZJA4GYZE/1W6QBvJSE/DsX9mbRm2lc7FjVG6MrPoYB29bsBc18eDd5XwwW2wQ/Xh7UTUpUgnsPF6fQVLbATpynjRwrgBf'
const ECDSA = 'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBOmvx/+nylwoDmca3JETRyJHv1micTngaJIPQQSUteTwIvQaMIYqL8t+gCmRCaQoQILVLY/9kgEtvb7dfPjMN3s='

// Output of the system `ssh-keygen -H` for:
//   example.com <keyonly>
//   [127.0.0.1]:2203 <keyonly>
//   gateway.example.org,192.0.2.7 <jump>      (split into two hashed lines by ssh-keygen)
const HASHED = [
    `|1|KmfSnCMSHRG2YJRtOgAw0mBPGrQ=|xkVCBDYa/6WDHvFPm/7oW9WIgVI= ${KEYONLY}`,
    `|1|6Gwe+32ibrzIZ7eJAnM5T3oXYzQ=|tm+csIb+vZoBJkxsB/K4i3TYIvU= ${KEYONLY}`,
    `|1|Hz1Qsc1zk9bfDRjeTSnCq7Pd9+Y=|MjVjS1LcAGDR6jWd78SlUmZAorA= ${JUMP}`,
    `|1|CHOis7wE1F4GVOYWjvlQiEhKmuI=|0Tiub5BSr+NSWeBO5StQtpNkHJM= ${JUMP}`,
    '',
].join('\n')

const FILE = '/home/me/.ssh/known_hosts'
function check (text: string, host: string, port: number, key: string, legacy: any[] = []) {
    return checkHostKey([{ file: FILE, lines: parseKnownHosts(text) }], legacy, host, port, blobOf(key))
}

describe('fingerprints', () => {
    it('match `ssh-keygen -lf` for the lab host keys', () => {
        // Literal output of: for f in test-env/hostkeys/*.pub; do ssh-keygen -lf "$f"; done
        const expected: Record<string, string> = {
            jump: 'SHA256:fFLASU1jkOOr+ik2oTQGbu24sIqSG5TvT7Y8pAnxuEA',
            jump2: 'SHA256:6PrWWmb/e9FmWG/pyy4ZAbFGXcJZTrMFIh6KHn4as+0',
            keyonly: 'SHA256:VeZewOs2eSWMEedUK517a88d0lKb8LBnY1TIaxA4YJQ',
            keyonly_rotated: 'SHA256:ez7fI/WuxllOGTjtB9bWCU8jItY6oJuHt1J3BPzql4s',
            password: 'SHA256:D+QrA3TiLg9tJ19/cFGMi4E0a513B2D6tHRZ7f0OF/I',
            target: 'SHA256:OXShJtgdcUcC67URL3t0R7BeqvUrrRhzraJjwMpAcrA',
            target2: 'SHA256:gskqt/7tcgFYU4SJJ9XhRgWsEdo+eTNtLhJsyE3tT7Y',
            totp: 'SHA256:wlBa3pj0I1z4CRHPh6MjAI0VsJUy9vOF9rqUbHLeGtw',
        }
        for (const [name, fingerprint] of Object.entries(expected)) {
            assert.equal(fingerprintSHA256(blobOf(labKey(name))), fingerprint, name)
        }
        assert.equal(fingerprintSHA256(blobOf(RSA)), 'SHA256:+MQoBkV8ZmL7Iu/ANaURgRSMIZRana5yDOlG6p9R6HM')
        assert.equal(fingerprintSHA256(blobOf(ECDSA)), 'SHA256:lg6aYeKyZzSCGWcEnxEIXHqOklWZpLmHkhrgbYc5VVs')
    })

    it('reads the key type from the blob', () => {
        assert.equal(keyTypeFromBlob(blobOf(KEYONLY)), 'ssh-ed25519')
        assert.equal(keyTypeFromBlob(blobOf(RSA)), 'ssh-rsa')
        assert.equal(keyTypeFromBlob(blobOf(ECDSA)), 'ecdsa-sha2-nistp256')
        assert.equal(keyTypeFromBlob(Buffer.from('garbage')), null)
        assert.equal(keyTypeFromBlob(Buffer.alloc(0)), null)
    })
})

describe('host key check', () => {
    it('reports an unknown host', () => {
        const result = check(`other.example.com ${KEYONLY}\n`, 'example.com', 22, KEYONLY)
        assert.equal(result.status, 'unknown')
        assert.equal(result.keyType, 'ssh-ed25519')
        assert.equal(result.fingerprint, 'SHA256:VeZewOs2eSWMEedUK517a88d0lKb8LBnY1TIaxA4YJQ')
        assert.equal(check('', 'example.com', 22, KEYONLY).status, 'unknown')
    })

    it('matches a known key', () => {
        const result = check(`# mine\nexample.com ${KEYONLY} some comment\n`, 'example.com', 22, KEYONLY)
        assert.equal(result.status, 'match')
        assert.deepEqual(result.matched, {
            file: FILE, lineNumber: 2, keyType: 'ssh-ed25519', hostField: 'example.com',
            fingerprint: 'SHA256:VeZewOs2eSWMEedUK517a88d0lKb8LBnY1TIaxA4YJQ',
        })
    })

    it('host names are case-insensitive', () => {
        assert.equal(check(`Example.COM ${KEYONLY}\n`, 'eXample.com', 22, KEYONLY).status, 'match')
    })

    it('reports a changed key with file and line of the old one', () => {
        const result = check(`# c\n\nexample.com ${KEYONLY}\n`, 'example.com', 22, ROTATED)
        assert.equal(result.status, 'changed')
        assert.equal(result.fingerprint, 'SHA256:ez7fI/WuxllOGTjtB9bWCU8jItY6oJuHt1J3BPzql4s')
        assert.deepEqual(result.offending, [{
            file: FILE, lineNumber: 3, keyType: 'ssh-ed25519', hostField: 'example.com',
            fingerprint: 'SHA256:VeZewOs2eSWMEedUK517a88d0lKb8LBnY1TIaxA4YJQ',
        }])
    })

    it('accepts any of several keys of the same type, as OpenSSH does', () => {
        const text = `example.com ${KEYONLY}\nexample.com ${ROTATED}\n`
        assert.equal(check(text, 'example.com', 22, ROTATED).status, 'match')
        assert.equal(check(text, 'example.com', 22, JUMP).status, 'changed')
        assert.equal(check(text, 'example.com', 22, JUMP).offending.length, 2)
    })

    it('handles several key types per host', () => {
        const text = `example.com ${RSA}\nexample.com ${ECDSA}\n`
        assert.equal(check(text, 'example.com', 22, RSA).status, 'match')
        assert.equal(check(text, 'example.com', 22, ECDSA).status, 'match')
        // known host, but no key of this type on record: must not pass as a plain unknown host
        const result = check(text, 'example.com', 22, KEYONLY)
        assert.equal(result.status, 'new-key-type')
        assert.deepEqual(result.otherTypes.map(x => x.keyType), ['ssh-rsa', 'ecdsa-sha2-nistp256'])
        assert.deepEqual(result.otherTypes.map(x => x.lineNumber), [1, 2])
    })

    it('matches hashed entries written by ssh-keygen -H', () => {
        assert.equal(check(HASHED, 'example.com', 22, KEYONLY).status, 'match')
        assert.equal(check(HASHED, 'EXAMPLE.com', 22, KEYONLY).status, 'match')
        assert.equal(check(HASHED, '127.0.0.1', 2203, KEYONLY).status, 'match')
        assert.equal(check(HASHED, 'gateway.example.org', 22, JUMP).status, 'match')
        assert.equal(check(HASHED, '192.0.2.7', 22, JUMP).status, 'match')
        assert.equal(check(HASHED, 'example.org', 22, KEYONLY).status, 'unknown')
        assert.equal(check(HASHED, '127.0.0.1', 22, KEYONLY).status, 'unknown')

        const changed = check(HASHED, '127.0.0.1', 2203, ROTATED)
        assert.equal(changed.status, 'changed')
        assert.equal(changed.offending[0].lineNumber, 2)
    })

    it('qualifies non-default ports as [host]:port', () => {
        assert.equal(knownHostsHostToken('Example.com', 22), 'example.com')
        assert.equal(knownHostsHostToken('example.com', 2222), '[example.com]:2222')
        const text = `[example.com]:2222 ${KEYONLY}\n`
        assert.equal(check(text, 'example.com', 2222, KEYONLY).status, 'match')
        assert.equal(check(text, 'example.com', 2222, ROTATED).status, 'changed')
        // an entry for another port says nothing about port 22 or port 2200
        assert.equal(check(text, 'example.com', 22, ROTATED).status, 'unknown')
        assert.equal(check(text, 'example.com', 2200, ROTATED).status, 'unknown')
    })

    it('falls back to the bare host name for a non-default port only when the key matches', () => {
        const text = `example.com ${KEYONLY}\n`
        assert.equal(check(text, 'example.com', 2222, KEYONLY).status, 'match')
        assert.equal(check(text, 'example.com', 2222, ROTATED).status, 'unknown')
        // a specific entry for the port wins over the bare host name
        assert.equal(check(`${text}[example.com]:2222 ${ROTATED}\n`, 'example.com', 2222, KEYONLY).status, 'changed')
    })

    it('supports wildcards', () => {
        assert.equal(matchWildcard('*.example.com', 'a.example.com'), true)
        assert.equal(matchWildcard('*.example.com', 'example.com'), false)
        assert.equal(matchWildcard('host-?', 'host-1'), true)
        assert.equal(matchWildcard('host-?', 'host-'), false)
        assert.equal(matchWildcard('host-?', 'host-12'), false)
        assert.equal(matchWildcard('*', ''), true)
        assert.equal(matchWildcard('a*b*c', 'aXbXbYc'), true)
        assert.equal(matchWildcard('a*b*c', 'aXbXbY'), false)
        // must stay fast on patterns that make a naive regex explode
        assert.equal(matchWildcard('*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(5000)), false)

        const text = `*.example.com,192.168.1.? ${KEYONLY}\n`
        assert.equal(check(text, 'db.example.com', 22, KEYONLY).status, 'match')
        assert.equal(check(text, '192.168.1.7', 22, KEYONLY).status, 'match')
        assert.equal(check(text, '192.168.1.77', 22, KEYONLY).status, 'unknown')
        assert.equal(check(text, 'db.example.com', 22, ROTATED).status, 'changed')
    })

    it('supports negation', () => {
        const text = `*.example.com,!evil.example.com ${KEYONLY}\n`
        assert.equal(check(text, 'good.example.com', 22, KEYONLY).status, 'match')
        assert.equal(check(text, 'evil.example.com', 22, KEYONLY).status, 'unknown')
        // a list of negations alone never matches
        assert.equal(check(`!evil.example.com ${KEYONLY}\n`, 'good.example.com', 22, KEYONLY).status, 'unknown')
    })

    it('hard-fails a revoked key, even when the same key is also trusted', () => {
        const text = `example.com ${KEYONLY}\n@revoked * ${KEYONLY}\n`
        const result = check(text, 'example.com', 22, KEYONLY)
        assert.equal(result.status, 'revoked')
        assert.equal(result.offending[0].lineNumber, 2)
        assert.equal(check(text, 'unknown.example.net', 4022, KEYONLY).status, 'revoked')
        // revocation is per key: another key is judged normally
        assert.equal(check(text, 'example.com', 22, ROTATED).status, 'changed')
        // and per host pattern
        assert.equal(check(`@revoked other.example.com ${KEYONLY}\n`, 'example.com', 22, KEYONLY).status, 'unknown')
    })

    it('does not use @cert-authority lines for trust and ignores unknown markers', () => {
        const text = `@cert-authority *.example.com ${KEYONLY}\n@bogus example.com ${KEYONLY}\n`
        assert.equal(check(text, 'a.example.com', 22, KEYONLY).status, 'unknown')
        assert.equal(check(text, 'a.example.com', 22, ROTATED).status, 'unknown')
        assert.equal(check(text, 'example.com', 22, KEYONLY).status, 'unknown')
        assert.deepEqual(parseKnownHosts(text).map(x => [x.kind, x.marker]), [['entry', 'cert-authority'], ['invalid', null]])
    })

    it('reads CRLF files', () => {
        const text = `# comment\r\nexample.com ${KEYONLY}\r\n\r\n[example.com]:2222 ${JUMP} with comment\r\n`
        const lines = parseKnownHosts(text)
        assert.deepEqual(lines.map(x => x.kind), ['comment', 'entry', 'blank', 'entry'])
        assert.equal(lines[3].comment, 'with comment')
        assert.equal(check(text, 'example.com', 22, KEYONLY).status, 'match')
        assert.equal(check(text, 'example.com', 2222, JUMP).status, 'match')
        assert.equal(check(text, 'example.com', 22, ROTATED).offending[0].lineNumber, 2)
    })

    it('tolerates garbage', () => {
        const text = [
            '',
            '   ',
            '# comment',
            '\t# indented comment',
            'justonefield',
            'example.com ssh-ed25519',
            'example.com ssh-ed25519 not*base64',
            `example.com ssh-rsa ${KEYONLY.split(' ')[1]}`, // type does not match the blob
            'example.com 1024 65537 1234567890', // SSH1
            '|1|short|hash ' + KEYONLY,
            '|2|KmfSnCMSHRG2YJRtOgAw0mBPGrQ=|xkVCBDYa/6WDHvFPm/7oW9WIgVI= ' + KEYONLY,
            '\u0000\u0001\u00ff binary \u0080',
            `  example.com\t${KEYONLY}   trailing   comment  `,
        ].join('\n')
        const lines = parseKnownHosts(text)
        assert.deepEqual(lines.map(x => x.kind), [
            'blank', 'blank', 'comment', 'comment', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'entry',
        ])
        const result = check(text, 'example.com', 22, KEYONLY)
        assert.equal(result.status, 'match')
        assert.equal(result.matched?.lineNumber, 13)
        // none of the broken lines counts as "another key for this host"
        assert.equal(check(lines.slice(0, 12).map(x => x.raw).join('\n'), 'example.com', 22, KEYONLY).status, 'unknown')
    })

    it('never matches when no host name is given', () => {
        assert.equal(check(`* ${KEYONLY}\n`, '', 22, KEYONLY).status, 'unknown')
        assert.equal(check(`* ${KEYONLY}\n`, '  ', 22, ROTATED).status, 'unknown')
    })
})

describe('host key algorithm order', () => {
    const types = (text: string, host: string, port: number, legacy: any[] = []) =>
        knownHostKeyTypes([{ file: FILE, lines: parseKnownHosts(text) }], legacy, host, port)
    const DEFAULT = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp521', 'rsa-sha2-256', 'rsa-sha2-512', 'ssh-rsa']

    it('lists the key types on record for the host', () => {
        const text = `example.com ${RSA}\nother.example.com ${KEYONLY}\nexample.com,192.0.2.1 ${ECDSA}\nexample.com ${RSA}\n`
        assert.deepEqual(types(text, 'Example.com', 22), ['ssh-rsa', 'ecdsa-sha2-nistp256'])
        assert.deepEqual(types(text, 'other.example.com', 22), ['ssh-ed25519'])
        assert.deepEqual(types(text, 'unknown.example.com', 22), [])
        assert.deepEqual(types(text, '', 22), [])
    })

    it('finds hashed entries', () => {
        assert.deepEqual(types(HASHED, 'example.com', 22), ['ssh-ed25519'])
        assert.deepEqual(types(HASHED, '127.0.0.1', 2203), ['ssh-ed25519'])
        assert.deepEqual(types(HASHED, '127.0.0.1', 22), [])
    })

    it('does not count revoked keys and certificate authorities', () => {
        const text = `@revoked example.com ${RSA}\n@cert-authority example.com ${ECDSA}\nexample.com ${KEYONLY}\n`
        assert.deepEqual(types(text, 'example.com', 22), ['ssh-ed25519'])
    })

    it('uses the bare host name on another port only when the port has no entry', () => {
        assert.deepEqual(types(`example.com ${RSA}\n`, 'example.com', 2222), ['ssh-rsa'])
        assert.deepEqual(types(`example.com ${RSA}\n[example.com]:2222 ${KEYONLY}\n`, 'example.com', 2222), ['ssh-ed25519'])
        assert.deepEqual(types(`[example.com]:2222 ${KEYONLY}\n`, 'example.com', 22), [])
    })

    it('includes the legacy store', () => {
        const legacy = [{ host: 'example.com', port: 2203, type: 'ssh-ed25519', digest: 'x' }]
        assert.deepEqual(types('', 'example.com', 2203, legacy), ['ssh-ed25519'])
        assert.deepEqual(types('', 'example.com', 22, legacy), [])
    })

    it('moves the algorithms of a pinned key type to the front', () => {
        assert.deepEqual(preferKnownHostKeyAlgorithms(DEFAULT, ['ecdsa-sha2-nistp256']),
            ['ecdsa-sha2-nistp256', 'ssh-ed25519', 'ecdsa-sha2-nistp521', 'rsa-sha2-256', 'rsa-sha2-512', 'ssh-rsa'])
    })

    it('maps an RSA key to every RSA signature algorithm, in the configured order', () => {
        assert.deepEqual(preferKnownHostKeyAlgorithms(DEFAULT, ['ssh-rsa']),
            ['rsa-sha2-256', 'rsa-sha2-512', 'ssh-rsa', 'ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp521'])
        // upstream Tabby may have stored the algorithm name instead of the key type
        assert.deepEqual(preferKnownHostKeyAlgorithms(DEFAULT, ['rsa-sha2-512']),
            ['rsa-sha2-256', 'rsa-sha2-512', 'ssh-rsa', 'ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp521'])
    })

    it('keeps the configured order among several pinned types', () => {
        assert.deepEqual(preferKnownHostKeyAlgorithms(DEFAULT, ['ssh-rsa', 'ssh-ed25519']),
            ['ssh-ed25519', 'rsa-sha2-256', 'rsa-sha2-512', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp521'])
    })

    it('never adds an algorithm the profile does not allow and changes nothing for an unknown host', () => {
        assert.deepEqual(preferKnownHostKeyAlgorithms(['ssh-ed25519', 'rsa-sha2-512'], ['ecdsa-sha2-nistp256']), ['ssh-ed25519', 'rsa-sha2-512'])
        assert.deepEqual(preferKnownHostKeyAlgorithms(['ssh-ed25519', 'rsa-sha2-512'], ['ssh-rsa']), ['rsa-sha2-512', 'ssh-ed25519'])
        assert.deepEqual(preferKnownHostKeyAlgorithms(DEFAULT, []), DEFAULT)
    })
})

describe('legacy config store', () => {
    const digest = (key: string) => fingerprintSHA256(blobOf(key)).slice('SHA256:'.length) + '='
    const legacy = [{ host: 'example.com', port: 2203, type: 'ssh-ed25519', digest: digest(KEYONLY) }]

    it('is honoured when the file says nothing', () => {
        const result = check('', 'example.com', 2203, KEYONLY, legacy)
        assert.equal(result.status, 'match')
        assert.equal(result.matched?.file, null)
        assert.equal(check('', 'example.com', 22, KEYONLY, legacy).status, 'unknown')
    })

    it('blocks a changed key and shows the old fingerprint in OpenSSH form', () => {
        const result = check('', 'example.com', 2203, ROTATED, legacy)
        assert.equal(result.status, 'changed')
        assert.deepEqual(result.offending, [{
            file: null, lineNumber: 0, keyType: 'ssh-ed25519', hostField: '[example.com]:2203',
            fingerprint: 'SHA256:VeZewOs2eSWMEedUK517a88d0lKb8LBnY1TIaxA4YJQ',
        }])
    })

    it('never overrides the file', () => {
        // file knows the rotated key: the stale legacy entry must not block it...
        assert.equal(check(`[example.com]:2203 ${ROTATED}\n`, 'example.com', 2203, ROTATED, legacy).status, 'match')
        // ...and must not let the old key through either
        assert.equal(check(`[example.com]:2203 ${ROTATED}\n`, 'example.com', 2203, KEYONLY, legacy).status, 'changed')
        // a revocation in the file beats a legacy match
        assert.equal(check(`@revoked * ${KEYONLY}\n`, 'example.com', 2203, KEYONLY, legacy).status, 'revoked')
    })

    it('counts as "known with another key type"', () => {
        assert.equal(check('', 'example.com', 2203, RSA, legacy).status, 'new-key-type')
    })
})

describe('writing', () => {
    it('formats plain and port-qualified entries', () => {
        assert.equal(formatKnownHostsLine('Example.com', 22, blobOf(KEYONLY)), `example.com ${KEYONLY}`)
        assert.equal(formatKnownHostsLine('127.0.0.1', 2203, blobOf(KEYONLY)), `[127.0.0.1]:2203 ${KEYONLY}`)
        assert.equal(formatKnownHostsLine('::1', 22, blobOf(RSA)), `::1 ${RSA}`)
    })

    it('writes hashed entries identical to ssh-keygen -H for the same salt', () => {
        const salt = Buffer.from('KmfSnCMSHRG2YJRtOgAw0mBPGrQ=', 'base64')
        assert.equal(formatKnownHostsLine('example.com', 22, blobOf(KEYONLY), { hash: true, salt }), HASHED.split('\n')[0])
        const salt2 = Buffer.from('6Gwe+32ibrzIZ7eJAnM5T3oXYzQ=', 'base64')
        assert.equal(formatKnownHostsLine('127.0.0.1', 2203, blobOf(KEYONLY), { hash: true, salt: salt2 }), HASHED.split('\n')[1])
    })

    it('uses a fresh random salt and the result matches only that host', () => {
        const a = formatKnownHostsLine('example.com', 22, blobOf(KEYONLY), { hash: true })
        const b = formatKnownHostsLine('example.com', 22, blobOf(KEYONLY), { hash: true })
        assert.notEqual(a, b)
        assert.match(a, /^\|1\|[A-Za-z0-9+/]{27}=\|[A-Za-z0-9+/]{27}= ssh-ed25519 /)
        const [line] = parseKnownHosts(a)
        assert.equal(lineMatchesHostToken(line, 'example.com'), true)
        assert.equal(lineMatchesHostToken(line, 'example.org'), false)
    })

    it('refuses host names that would change the meaning of the line', () => {
        for (const host of ['', '  ', '*', 'a,b', '!a', 'a b', '|1|x|y', '#a', '@revoked', 'a\nb']) {
            assert.throws(() => formatKnownHostsLine(host, 22, blobOf(KEYONLY)), JSON.stringify(host))
        }
        assert.throws(() => formatKnownHostsLine('example.com', 22, Buffer.from('nope')))
    })

    it('appends without touching existing bytes', () => {
        const line = `example.com ${KEYONLY}`
        assert.equal(textToAppend('', line), line + '\n')
        assert.equal(textToAppend(`a ${JUMP}\n`, line), line + '\n')
        // no trailing newline: start on a new line instead of gluing two entries together
        assert.equal(textToAppend(`a ${JUMP}`, line), '\n' + line + '\n')
        // CRLF files stay CRLF
        assert.equal(textToAppend(`a ${JUMP}\r\n`, line), line + '\r\n')
        assert.equal(textToAppend(`# x\r\na ${JUMP}`, line), '\r\n' + line + '\r\n')
    })

    it('removes exactly the requested lines', () => {
        const text = `# header\r\nexample.com ${KEYONLY}\n\n${HASHED}  junk line\nlast.example.com ${JUMP}`
        const lines = parseKnownHosts(text)
        assert.equal(removeLines(text, []), text)
        // a plain entry
        assert.equal(removeLines(text, [2]), text.replace(`example.com ${KEYONLY}\n`, ''))
        // a hashed entry, found the way the app finds it: by host
        const hashedLine = lines.find(x => x.hashed && lineMatchesHostToken(x, '[127.0.0.1]:2203'))!
        assert.equal(hashedLine.lineNumber, 5)
        const without = removeLines(text, [hashedLine.lineNumber])
        assert.equal(without, text.replace(HASHED.split('\n')[1] + '\n', ''))
        assert.equal(check(without, '127.0.0.1', 2203, KEYONLY).status, 'unknown')
        assert.equal(check(without, 'example.com', 22, KEYONLY).status, 'match')
        // the last line, which has no terminator
        assert.equal(removeLines(text, [lines.length]), text.slice(0, text.lastIndexOf('last.example.com')))
    })
})

describe('file store', () => {
    const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-known-hosts-'))

    it('resolves the paths', () => {
        const home = path.join(path.sep, 'home', 'me')
        assert.equal(resolveUserKnownHostsPath('', home), path.join(home, '.ssh', 'known_hosts'))
        assert.equal(resolveUserKnownHostsPath(null, home), path.join(home, '.ssh', 'known_hosts'))
        assert.equal(resolveUserKnownHostsPath('  ', home), path.join(home, '.ssh', 'known_hosts'))
        assert.equal(resolveUserKnownHostsPath('~/lab/kh', home), path.join(home, 'lab', 'kh'))
        assert.equal(resolveUserKnownHostsPath('~\\lab\\kh', home), path.join(home, 'lab\\kh'))
        assert.equal(resolveUserKnownHostsPath('D:\\kh', home), 'D:\\kh')
        assert.equal(systemKnownHostsPath('linux', {}), '/etc/ssh/ssh_known_hosts')
        assert.equal(systemKnownHostsPath('darwin', {}), '/etc/ssh/ssh_known_hosts')
        assert.equal(systemKnownHostsPath('win32', { PROGRAMDATA: 'D:\\PD' }), 'D:\\PD\\ssh\\ssh_known_hosts')
        assert.equal(systemKnownHostsPath('win32', {}), 'C:\\ProgramData\\ssh\\ssh_known_hosts')
    })

    it('a missing file reads as no file', async () => {
        const dir = tmp()
        assert.equal(await readKnownHostsFile(path.join(dir, 'known_hosts')), null)
        fs.writeFileSync(path.join(dir, 'plain-file'), '')
        // ENOTDIR: a component of the path is not a directory
        assert.equal(await readKnownHostsFile(path.join(dir, 'plain-file', 'known_hosts')), null)
    })

    it('a file that exists but cannot be read is an error, not "no file"', async () => {
        const dir = tmp()
        // EISDIR
        await assert.rejects(readKnownHostsFile(dir), (error: any) => error.code === 'EISDIR')
        assert.equal(await readKnownHostsFile(dir, { tolerateUnreadable: true }), null)

        if (process.platform !== 'win32' && process.getuid?.() !== 0) {
            const file = path.join(dir, 'known_hosts')
            fs.writeFileSync(file, `example.com ${KEYONLY}\n`, { mode: 0o000 })
            try {
                await assert.rejects(readKnownHostsFile(file), (error: any) => error.code === 'EACCES')
                assert.equal(await readKnownHostsFile(file, { tolerateUnreadable: true }), null)
            } finally {
                fs.chmodSync(file, 0o600)
            }
        }
    })

    it('creates .ssh and the file with private permissions', async () => {
        const file = path.join(tmp(), '.ssh', 'known_hosts')
        assert.equal(await readKnownHostsFile(file), null)
        await appendToKnownHostsFile(file, textToAppend('', `example.com ${KEYONLY}`))
        assert.equal(await readKnownHostsFile(file), `example.com ${KEYONLY}\n`)
        if (process.platform !== 'win32') {
            assert.equal(fs.statSync(file).mode & 0o777, 0o600)
            assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700)
        }
    })

    it('appending keeps every existing byte, including CRLF and non-UTF-8 bytes', async () => {
        const file = path.join(tmp(), 'known_hosts')
        const original = Buffer.concat([
            Buffer.from(`# caf\u00e9 \u2603\r\nexample.com ${KEYONLY}\r\n# latin1: `, 'utf8'),
            Buffer.from([0xe9, 0xff, 0x00, 0x80]),
            Buffer.from('\r\nno-newline-at-end', 'utf8'),
        ])
        fs.writeFileSync(file, original, { mode: 0o644 })
        const existing = (await readKnownHostsFile(file))!
        const line = formatKnownHostsLine('new.example.com', 2222, blobOf(JUMP))
        await appendToKnownHostsFile(file, textToAppend(existing, line))

        const after = fs.readFileSync(file)
        assert.deepEqual(after.subarray(0, original.length), original)
        assert.equal(after.subarray(original.length).toString('latin1'), `\r\n[new.example.com]:2222 ${JUMP}\r\n`)
        if (process.platform !== 'win32') {
            assert.equal(fs.statSync(file).mode & 0o777, 0o644, 'mode of an existing file is left alone')
        }
        const text = (await readKnownHostsFile(file))!
        assert.equal(check(text, 'new.example.com', 2222, JUMP).status, 'match')
        assert.equal(check(text, 'example.com', 22, KEYONLY).status, 'match')
    })

    it('rewrites through a temp file and keeps a .old backup', async () => {
        const dir = tmp()
        const file = path.join(dir, 'known_hosts')
        const original = Buffer.concat([
            Buffer.from(`# keep \u2603\r\n`, 'utf8'),
            Buffer.from([0xff, 0xfe, 0x0a]),
            Buffer.from(`example.com ${KEYONLY}\n${HASHED}`, 'utf8'),
        ])
        fs.writeFileSync(file, original, { mode: 0o600 })
        const text = (await readKnownHostsFile(file))!
        const target = parseKnownHosts(text).find(x => lineMatchesHostToken(x, 'example.com') && !x.hashed)!
        await rewriteKnownHostsFile(file, text, removeLines(text, [target.lineNumber]))

        assert.deepEqual(fs.readFileSync(file + '.old'), original)
        const expected = Buffer.concat([original.subarray(0, original.indexOf('example.com')), Buffer.from(HASHED)])
        assert.deepEqual(fs.readFileSync(file), expected)
        assert.deepEqual(fs.readdirSync(dir).sort(), ['known_hosts', 'known_hosts.old'])
        if (process.platform !== 'win32') {
            assert.equal(fs.statSync(file).mode & 0o777, 0o600)
        }
    })

    it('refuses to rewrite a file that changed in the meantime and leaves no temp file', async () => {
        const dir = tmp()
        const file = path.join(dir, 'known_hosts')
        fs.writeFileSync(file, `example.com ${KEYONLY}\n`)
        const text = (await readKnownHostsFile(file))!
        fs.appendFileSync(file, `other.example.com ${JUMP}\n`)
        await assert.rejects(rewriteKnownHostsFile(file, text, ''), /modified/)
        assert.equal(fs.readFileSync(file, 'utf8'), `example.com ${KEYONLY}\nother.example.com ${JUMP}\n`)
        assert.deepEqual(fs.readdirSync(dir), ['known_hosts'])
    })
})

describe('decision cache', () => {
    const key = blobOf(KEYONLY)

    it('hands a decision out once', () => {
        const cache = new HostKeyDecisionCache()
        cache.remember('Example.com', 22, key, 'rejected')
        assert.equal(cache.take('example.com', 22, key), 'rejected')
        assert.equal(cache.take('example.com', 22, key), null)
    })

    it('is bound to host, port and the exact key', () => {
        const cache = new HostKeyDecisionCache()
        cache.remember('example.com', 22, key, 'accepted')
        assert.equal(cache.take('example.com', 2222, key), null)
        assert.equal(cache.take('example.org', 22, key), null)
        assert.equal(cache.take('example.com', 22, blobOf(ROTATED)), null)
        assert.equal(cache.take('example.com', 22, key), 'accepted')
    })

    it('expires', () => {
        let now = 1000
        const cache = new HostKeyDecisionCache(500, () => now)
        cache.remember('example.com', 22, key, 'blocked')
        now = 1499
        assert.equal(cache.take('example.com', 22, key), 'blocked')
        cache.remember('example.com', 22, key, 'blocked')
        now = 2000
        assert.equal(cache.take('example.com', 22, key), null)
    })
})
