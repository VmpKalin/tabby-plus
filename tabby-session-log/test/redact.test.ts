import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { REDACTED, REDACTED_KEY, Redactor } from '../src/model/redact'

function redact (lines: string[], options = {}): string[] {
    const r = new Redactor(options)
    return lines.map(x => r.process(x)).filter((x): x is string => x !== null)
}

function one (line: string): string {
    return redact([line])[0]
}

describe('redaction: prompts', () => {
    it('removes what an echoing prompt shows', () => {
        assert.equal(one('Password: hunter2'), `Password: ${REDACTED}`)
        assert.equal(one('[sudo] password for bob: hunter2'), `[sudo] password for bob: ${REDACTED}`)
        assert.equal(one("Enter passphrase for key '/home/bob/.ssh/id_ed25519': correct horse"), `Enter passphrase for key '/home/bob/.ssh/id_ed25519': ${REDACTED}`)
        assert.equal(one('Verification code: 123456'), `Verification code: ${REDACTED}`)
        assert.equal(one('Enter PIN for token: 1234'), `Enter PIN for token: ${REDACTED}`)
        assert.equal(one('One-time password (OATH) for `bob\': 492811'), `One-time password (OATH) for \`bob': ${REDACTED}`)
    })

    it('leaves a prompt alone when nothing was echoed', () => {
        assert.equal(one('Password: '), 'Password: ')
        assert.equal(one("bob@host's password:"), "bob@host's password:")
    })

    it('does not touch ordinary lines', () => {
        for (const line of [
            'total 48',
            'drwxr-xr-x  5 bob staff  160 Dec 20 10:00 passwords-archive',
            'sshd[812]: Failed password for root from 10.0.0.9 port 51234 ssh2',
            'Dec 20 10:00:01 host CRON[1]: (root) CMD (run-parts /etc/cron.hourly)',
            'spinning up: 3 nodes',
            'PWD=/home/bob',
            'https://example.com/path?page=2',
            'commit 9fceb02d0ae598e95dc970b74767f19372d61af8',
            'The key to success: practice',
        ]) {
            assert.equal(one(line), line)
        }
    })

    it('the line after a prompt is kept by default and removed on request', () => {
        const lines = ['Enter password:', 'hunter2', 'Welcome']
        assert.deepEqual(redact(lines), lines)
        assert.deepEqual(redact(lines, { lineAfterPrompt: true }), ['Enter password:', REDACTED, 'Welcome'])
        assert.deepEqual(redact(['Password: ', '', 'Welcome'], { lineAfterPrompt: true }), ['Password: ', '', 'Welcome'])
    })
})

describe('redaction: tokens and keys', () => {
    it('authorization headers', () => {
        assert.equal(one('> Authorization: Bearer abc.def.ghi'), `> Authorization: Bearer ${REDACTED}`)
        assert.equal(one('Authorization: Basic dXNlcjpwYXNz'), `Authorization: Basic ${REDACTED}`)
        assert.equal(one('curl -H "authorization: bearer abc123" https://x'), `curl -H "authorization: bearer ${REDACTED}" https://x`)
        assert.equal(one('Proxy-Authorization: Basic dXNlcjpwYXNz'), `Proxy-Authorization: Basic ${REDACTED}`)
        assert.equal(one('token type Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc'), `token type Bearer ${REDACTED}`)
        assert.equal(one('X-Api-Key: 12345abcdef'), `X-Api-Key: ${REDACTED}`)
    })

    it('leaves the word bearer in prose', () => {
        assert.equal(one('the bearer of bad news'), 'the bearer of bad news')
        assert.equal(one('Authorization: required'), 'Authorization: required')
    })

    it('AWS keys', () => {
        assert.equal(one('aws_access_key_id = AKIAIOSFODNN7EXAMPLE'), `aws_access_key_id = ${REDACTED}`)
        assert.equal(one('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'), `aws_secret_access_key = ${REDACTED}`)
        assert.equal(one('    "SecretAccessKey": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",'), `    "SecretAccessKey": "${REDACTED}",`)
        assert.equal(one('export AWS_SESSION_TOKEN=FwoGZXIvYXdzEBYaDHh'), `export AWS_SESSION_TOKEN=${REDACTED}`)
        assert.equal(one('id ASIAY34FZKBOKMUTVV7A used'), `id ${REDACTED} used`)
    })

    it('does not take any capital word for an AWS key', () => {
        assert.equal(one('AKIASHORT and XAKIAIOSFODNN7EXAMPLE'), 'AKIASHORT and XAKIAIOSFODNN7EXAMPLE')
    })

    it('assignments', () => {
        assert.equal(one('DB_PASSWORD=s3cret'), `DB_PASSWORD=${REDACTED}`)
        assert.equal(one('export GITHUB_TOKEN="ghp_abc def"; echo ok'), `export GITHUB_TOKEN=${REDACTED}; echo ok`)
        assert.equal(one("api_key='abc' other=1"), `api_key=${REDACTED} other=1`)
        assert.equal(one('https://x/cb?user=bob&token=abc123&page=2'), `https://x/cb?user=bob&token=${REDACTED}&page=2`)
        assert.equal(one('mysql --password=abc -u root'), `mysql --password=${REDACTED} -u root`)
        assert.equal(one('tool --token abc123 --verbose'), `tool --token ${REDACTED} --verbose`)
        assert.equal(one('client_secret = abc'), `client_secret = ${REDACTED}`)
    })

    it('leaves assignments without a value and options followed by options', () => {
        assert.equal(one('password='), 'password=')
        assert.equal(one('tool --password --verbose'), 'tool --password --verbose')
    })

    it('passwords in URLs', () => {
        assert.equal(one('postgres://app:s3cret@db.internal:5432/app'), `postgres://app:${REDACTED}@db.internal:5432/app`)
        assert.equal(one('git clone https://bob:ghp_x@github.com/a/b.git'), `git clone https://bob:${REDACTED}@github.com/a/b.git`)
        assert.equal(one('ssh://bob@host:22/path'), 'ssh://bob@host:22/path')
        assert.equal(one('http://host:8080/a@b'), 'http://host:8080/a@b')
    })

    it('curl -u', () => {
        assert.equal(one('curl -u bob:s3cret https://x/api'), `curl -u bob:${REDACTED} https://x/api`)
        assert.equal(one('$ curl -s --user "bob:s3cret" https://x'), `$ curl -s --user "bob:${REDACTED}" https://x`)
        assert.equal(one('curl -ubob:s3cret https://x'), `curl -ubob:${REDACTED} https://x`)
    })

    it('leaves -u user:group of other programs, and curl -u without a password', () => {
        assert.equal(one('docker run -u 1000:1000 -e API_URL=x image'), 'docker run -u 1000:1000 -e API_URL=x image')
        assert.equal(one('curl -u bob https://x'), 'curl -u bob https://x')
        assert.equal(one('curl -O https://x/a-u:b'), 'curl -O https://x/a-u:b')
    })

    it('tokens with a well-known prefix', () => {
        assert.equal(one('remote: ghp_abcdefghijklmnopqrstuvwxyz0123456789 ok'), `remote: ${REDACTED} ok`)
        assert.equal(one('github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz'), REDACTED)
        assert.equal(one('slack xoxb-123456789012-abcdefghijkl'), `slack ${REDACTED}`)
        assert.equal(one('key sk-proj-abcdefghijklmnopqrstuvwx'), `key ${REDACTED}`)
        assert.equal(one('gho_abcdefghijklmnopqrstuvwxyz'), REDACTED)
    })

    it('leaves words that only look a little like tokens', () => {
        for (const line of [
            'task-abcdefghijklmnopqrstuvwxyz',
            'risk-assessment-for-the-next-quarter',
            'sk-short',
            'ghp_short',
            'xoxo-gossip',
            'the disk-usage-report-generator-tool ran',
            'highlight_ghp token',
        ]) {
            assert.equal(one(line), line)
        }
    })

    it('is stable when run on its own output', () => {
        const once = one('DB_PASSWORD=s3cret Authorization: Bearer abcdefghijklmnopqrstuvwxyz')
        assert.equal(one(once), once)
    })
})

describe('redaction: private keys', () => {
    const body = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW'
    const key = [
        '-----BEGIN OPENSSH PRIVATE KEY-----',
        'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
        'QyNTUxOQAAACDx+/0=',
        '-----END OPENSSH PRIVATE KEY-----',
    ]

    it('removes the block from BEGIN to END', () => {
        assert.deepEqual(redact(['$ cat id_ed25519', ...key, '$ ls']), ['$ cat id_ed25519', REDACTED_KEY, '$ ls'])
    })

    it('knows the other kinds', () => {
        for (const kind of ['RSA ', 'EC ', 'DSA ', 'ENCRYPTED ', '', 'PGP ']) {
            assert.deepEqual(redact([`-----BEGIN ${kind}PRIVATE KEY-----`, body, 'AAAA', `-----END ${kind}PRIVATE KEY-----`, 'x']), [REDACTED_KEY, 'x'])
        }
    })

    it('accepts the headers of the old encrypted format', () => {
        assert.deepEqual(redact(['-----BEGIN RSA PRIVATE KEY-----', 'Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,ABCD', '', body, body, 'AAAA', '-----END RSA PRIVATE KEY-----', 'x']), [REDACTED_KEY, 'x'])
    })

    it('a block on one line', () => {
        assert.equal(one('{"key":"-----BEGIN PRIVATE KEY-----\\nAAAA\\n-----END PRIVATE KEY-----\\n","id":1}'), `{"key":"${REDACTED_KEY}\\n","id":1}`)
    })

    it('keeps text before BEGIN and after END', () => {
        assert.deepEqual(redact(['key: -----BEGIN PRIVATE KEY-----  ', body, '-----END PRIVATE KEY----- tail']), [`key: ${REDACTED_KEY}`, ' tail'])
    })

    it('a block that was cut short ends at the first line that is not key material', () => {
        assert.deepEqual(redact(['-----BEGIN RSA PRIVATE KEY-----', body, body, 'bob@host:~$ ls -l', body]), [REDACTED_KEY, 'bob@host:~$ ls -l', body])
    })

    it('a line that only mentions the BEGIN marker starts nothing', () => {
        const lines = [
            'grep -- "-----BEGIN RSA PRIVATE KEY-----" *.pem',
            'Expected -----BEGIN OPENSSH PRIVATE KEY----- at the top of the file.',
            'total',
            'done',
            '',
            'c29tZSBiYXNlNjQgdGhhdCBpcyBub3QgYSBrZXkgYXQgYWxsLCBqdXN0IG91dHB1dA==',
        ]
        assert.deepEqual(redact(lines), lines)
    })

    it('ordinary words right after a BEGIN line are not taken for key material', () => {
        assert.deepEqual(redact(['-----BEGIN PRIVATE KEY-----', 'done', 'ok']), [REDACTED_KEY, 'done', 'ok'])
        assert.deepEqual(redact(['-----BEGIN PRIVATE KEY-----', 'error: no such file', 'x']), [REDACTED_KEY, 'error: no such file', 'x'])
    })

    it('after the short last line only END may follow', () => {
        assert.deepEqual(redact(['-----BEGIN PRIVATE KEY-----', body, 'QyNTUx==', 'total', 'drwx']), [REDACTED_KEY, 'total', 'drwx'])
    })

    it('a block is capped at 200 lines', () => {
        const out = redact(['-----BEGIN PRIVATE KEY-----', ...Array.from({ length: 300 }, () => body), 'end'])
        assert.equal(out.length, 1 + 100 + 1)
        assert.equal(out[0], REDACTED_KEY)
    })

    it('blank lines inside the body end the block', () => {
        assert.deepEqual(redact(['-----BEGIN PRIVATE KEY-----', body, '', body]), [REDACTED_KEY, '', body])
    })

    it('leaves certificates and public keys', () => {
        const lines = ['-----BEGIN CERTIFICATE-----', 'AAAA', '-----END CERTIFICATE-----', '-----BEGIN PUBLIC KEY-----', 'AAAA', '-----END PUBLIC KEY-----']
        assert.deepEqual(redact(lines), lines)
    })
})

describe('redaction: cost', () => {
    it('stays fast on long hostile lines', () => {
        const r = new Redactor()
        const lines = [
            'password '.repeat(1800),
            'pass'.repeat(4000),
            '-----BEGIN ' + 'A '.repeat(8000),
            'a://'.repeat(4000),
            'token='.repeat(2700),
            'Authorization:' + ' '.repeat(16000),
            '--password '.repeat(1400),
        ]
        const started = Date.now()
        for (const line of lines) {
            r.process(line)
        }
        assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`)
    })
})
