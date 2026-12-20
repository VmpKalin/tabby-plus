import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BUILTIN_PATTERNS, isIPv6, trimTrailing } from '../src/model/patterns.ts'
import { ALL, find, only, texts } from './helpers.ts'

const eq = (id: string, text: string, expected: string[]) => assert.deepEqual(texts(id, text), expected, `${id}: ${text}`)
const none = (id: string, ...lines: string[]) => lines.forEach(x => eq(id, x, []))

describe('url', () => {
    it('finds web and other addresses', () => {
        eq('url', 'see https://example.com/a/b?x=1&y=2#frag now', ['https://example.com/a/b?x=1&y=2#frag'])
        eq('url', 'HTTP://EXAMPLE.COM http://localhost:8080/', ['HTTP://EXAMPLE.COM', 'http://localhost:8080/'])
        eq('url', 'aws s3 cp s3://my-bucket/some/key.gz .', ['s3://my-bucket/some/key.gz'])
        eq('url', 'ssh://git@host:2222/repo.git wss://x.io/ws ftp://f.example/pub', ['ssh://git@host:2222/repo.git', 'wss://x.io/ws', 'ftp://f.example/pub'])
        eq('url', 'https://[::1]:8443/health', ['https://[::1]:8443/health'])
    })

    it('leaves out the punctuation around it', () => {
        eq('url', 'Go to https://example.com/docs.', ['https://example.com/docs'])
        eq('url', '(see https://example.com/a)', ['https://example.com/a'])
        eq('url', 'https://en.wikipedia.org/wiki/Foo_(bar), and', ['https://en.wikipedia.org/wiki/Foo_(bar)'])
        eq('url', '<https://example.com/x> "https://example.com/y" \'https://example.com/z\'', ['https://example.com/x', 'https://example.com/y', 'https://example.com/z'])
        eq('url', '[link](https://example.com/a?b=[1]);', ['https://example.com/a?b=[1]'])
        eq('url', 'https://example.com/a!?', ['https://example.com/a'])
    })

    it('finds scp-style remotes', () => {
        eq('url', 'origin  git@github.com:user/repo.git (fetch)', ['git@github.com:user/repo.git'])
        eq('url', 'scp deploy@10.0.0.5:/var/www/app.tar.gz .', ['deploy@10.0.0.5:/var/www/app.tar.gz'])
        eq('url', 'rsync me@host:~/backup/x', ['me@host:~/backup/x'])
    })

    it('ignores what is not one', () => {
        none('url', 'http://', 'https:// nothing', 'nothttps://x.example', 'example.com/path', 'mailto:me@example.com', 'me@example.com: hello', 'a://b', 'javascript://x')
    })
})

describe('ipv4', () => {
    it('finds addresses, ports and prefixes', () => {
        eq('ipv4', 'inet 10.0.0.5/16 brd 10.0.255.255 scope', ['10.0.0.5/16', '10.0.255.255'])
        eq('ipv4', 'listening on 0.0.0.0:5432, 127.0.0.1:65535', ['0.0.0.0:5432', '127.0.0.1:65535'])
        eq('ipv4', 'from 192.168.1.10.', ['192.168.1.10'])
        eq('ipv4', '(255.255.255.255)', ['255.255.255.255'])
        eq('ipv4', 'ip-10-0-1-5 is 10.0.1.5', ['10.0.1.5'])
        eq('ipv4', '10.0.0.1:22: Connection refused', ['10.0.0.1:22'])
    })

    it('drops a port or prefix that cannot be one', () => {
        eq('ipv4', '10.0.0.1:99999', ['10.0.0.1'])
        eq('ipv4', '10.0.0.1/64', ['10.0.0.1'])
        eq('ipv4', '10.0.0.1:80a', ['10.0.0.1'])
    })

    it('ignores versions and bad octets', () => {
        none('ipv4', '256.1.1.1', '1.2.3', '1.2.3.4.5', 'v1.2.3.4', '1.2.3.4a', '10.0.0.1234', '1.2.3.999', 'a1.2.3.4', '01.2.3.4567')
    })
})

describe('ipv6', () => {
    it('finds addresses', () => {
        eq('ipv6', 'inet6 fe80::1ff:fe23:4567:890a/64 scope link', ['fe80::1ff:fe23:4567:890a/64'])
        eq('ipv6', 'ping ::1', ['::1'])
        eq('ipv6', '2001:0db8:85a3:0000:0000:8a2e:0370:7334', ['2001:0db8:85a3:0000:0000:8a2e:0370:7334'])
        eq('ipv6', 'route 2001:db8::/32 via fe80::1%eth0', ['2001:db8::/32', 'fe80::1%eth0'])
        eq('ipv6', 'mapped ::ffff:192.168.1.1 ok', ['::ffff:192.168.1.1'])
        eq('ipv6', 'https://[2001:db8::1]:8443/', ['2001:db8::1'])
        eq('ipv6', 'fe80::1: unreachable', ['fe80::1'])
        eq('ipv6', 'FE80::ABCD:1', ['FE80::ABCD:1'])
    })

    it('ignores times, MAC addresses and code', () => {
        none('ipv6', '12:34:56', '10:30:00.123', '00:1a:2b:3c:4d:5e', 'std::string a::b', 'error: failed', 'a:b', '::', 'feed: me', '1:2:3:4:5:6:7:8:9', '1::2::3', '2001:db8::/129', 'dead::beef', '12345::1')
    })

    it('validates', () => {
        assert.ok(isIPv6('1:2:3:4:5:6:7:8'))
        assert.ok(isIPv6('1:2:3:4:5:6:1.2.3.4'))
        assert.ok(isIPv6('a:b:c:d::'))
        assert.ok(!isIPv6('1:2:3:4:5:6:7'))
        assert.ok(!isIPv6('1:2:3:4:5:6:7:1.2.3.4'))
        assert.ok(!isIPv6('::1.2.3.256'))
        assert.ok(!isIPv6('1.2.3.4'))
    })
})

describe('mac', () => {
    it('finds the three notations', () => {
        eq('mac', 'ether 00:1a:2b:3c:4d:5e txqueuelen', ['00:1a:2b:3c:4d:5e'])
        eq('mac', 'Physical Address: 00-1A-2B-3C-4D-5E', ['00-1A-2B-3C-4D-5E'])
        eq('mac', 'cisco 001a.2b3c.4d5e here.', ['001a.2b3c.4d5e'])
    })

    it('ignores other things with colons', () => {
        none('mac', '00:1a:2b:3c:4d', '00:1a:2b:3c:4d:5e:6f', '00:1a-2b:3c-4d:5e', '12:34:56', 'g0:1a:2b:3c:4d:5e', '001a.2b3c.4d5e.6f70', 'x00:1a:2b:3c:4d:5e')
    })
})

describe('uuid', () => {
    it('finds them', () => {
        eq('uuid', 'id=123e4567-e89b-12d3-a456-426614174000;', ['123e4567-e89b-12d3-a456-426614174000'])
        eq('uuid', 'req-123E4567-E89B-12D3-A456-426614174000', ['123E4567-E89B-12D3-A456-426614174000'])
    })

    it('ignores near misses', () => {
        none('uuid', '123e4567-e89b-12d3-a456-42661417400', '123e4567-e89b-12d3-a456-4266141740000', '123e4567e89b12d3a456426614174000', 'g23e4567-e89b-12d3-a456-426614174000')
    })
})

describe('hash', () => {
    it('finds git hashes, container ids and digests', () => {
        eq('hash', 'commit 2aca43da5e1f0c9b8a7d6e5f4c3b2a1908f7e6d5 (HEAD)', ['2aca43da5e1f0c9b8a7d6e5f4c3b2a1908f7e6d5'])
        eq('hash', '9b0a37f3 Security review', ['9b0a37f3'])
        eq('hash', '* 42f7872 fix', ['42f7872'])
        eq('hash', '3f4e5d6c7b8a   nginx:latest', ['3f4e5d6c7b8a'])
        const digest = 'a'.repeat(32) + '1'.repeat(32)
        eq('hash', `Digest: sha256:${digest}`, [`sha256:${digest}`])
        eq('hash', `id ${digest}.`, [digest])
        eq('hash', 'index 83db48f..bf2a9c1 100644', ['83db48f', 'bf2a9c1'])
    })

    it('ignores words, numbers and other hex', () => {
        none('hash', 'defaced', 'effaced acceded', '20261220', '1234567', 'abc123', '0xdeadbeef12', 'ABCDEF1234', 'abc1234_x', 'xabc1234', '#ff00aa', 'a1'.repeat(25))
    })
})

describe('email', () => {
    it('finds addresses', () => {
        eq('email', 'Author: Jane Doe <jane.doe+git@mail.example.co.uk>', ['jane.doe+git@mail.example.co.uk'])
        eq('email', 'mailto:ops@example.com, ok.', ['ops@example.com'])
        eq('email', 'x_y@a-b.io.', ['x_y@a-b.io'])
    })

    it('ignores prompts and handles', () => {
        none('email', 'root@server:~#', 'user@localhost', '@handle', 'a@b.c', 'me@example.c0m9', 'foo@.com', 'a@b..com x')
    })
})

describe('aws', () => {
    it('finds ARNs', () => {
        eq('arn', '"Arn": "arn:aws:iam::123456789012:role/deploy-role",', ['arn:aws:iam::123456789012:role/deploy-role'])
        eq('arn', 'arn:aws:s3:::my-bucket/logs/*.gz and', ['arn:aws:s3:::my-bucket/logs/*.gz'])
        eq('arn', 'arn:aws-us-gov:ec2:us-gov-west-1:123456789012:instance/i-0123456789abcdef0.', ['arn:aws-us-gov:ec2:us-gov-west-1:123456789012:instance/i-0123456789abcdef0'])
        eq('arn', 'arn:aws:lambda:eu-west-1:123456789012:function:my-fn:42', ['arn:aws:lambda:eu-west-1:123456789012:function:my-fn:42'])
        eq('arn', 'arn:aws:iam::aws:policy/AdministratorAccess', ['arn:aws:iam::aws:policy/AdministratorAccess'])
    })

    it('ignores what only starts like an ARN', () => {
        none('arn', 'arn:aws:iam', 'arn:azure:iam::1:role/x', 'barn:aws:iam::123456789012:role/x', 'arn:aws:iam::12345:role/x', 'arn:aws:s3::: ')
    })

    it('finds resource ids', () => {
        eq('aws-id', 'i-0123456789abcdef0 running sg-0a1b2c3d', ['i-0123456789abcdef0', 'sg-0a1b2c3d'])
        eq('aws-id', 'vpc-0123456789abcdef0/subnet-0fedcba9876543210,', ['vpc-0123456789abcdef0', 'subnet-0fedcba9876543210'])
        eq('aws-id', 'ami-12345678 vol-0123456789abcdef0 eni-0123456789abcdef0 tgw-attach-0123456789abcdef0', ['ami-12345678', 'vol-0123456789abcdef0', 'eni-0123456789abcdef0', 'tgw-attach-0123456789abcdef0'])
        eq('aws-id', '"GroupId": "sg-0123456789abcdef0"', ['sg-0123456789abcdef0'])
    })

    it('ignores look-alikes', () => {
        none('aws-id', 'i-123', 'i-0123456789abcdef', 'i-0123456789abcdef01', 'api-0a1b2c3d', 'sg-0A1B2C3D', 'sg-0a1b2c3d-x', 'x-sg-0a1b2c3d', 'i-xyzxyzxy', 'vpc_0a1b2c3d')
    })
})

describe('k8s', () => {
    it('finds pod names of deployments', () => {
        eq('k8s', 'api-server-66b6c48dd5-4jw2x   1/1   Running', ['api-server-66b6c48dd5-4jw2x'])
        eq('k8s', 'pod/coredns-5d78c9869d-x7k2p', ['coredns-5d78c9869d-x7k2p'])
        eq('k8s', 'kube-system   my.app-7d4b9c6f58-zx8vq', ['my.app-7d4b9c6f58-zx8vq'])
    })

    it('ignores hyphenated words', () => {
        none('k8s', 'long-running-background-tasks', 'some-application-settings', 'api-server-66b6c48dd5', 'web-0', 'a-bcdfghjk-lmnpq-more', 'API-66b6c48dd5-4jw2x', 'well-structured-words', 'foo-https')
    })
})

describe('path', () => {
    it('finds absolute, home and dot paths', () => {
        eq('path', 'cat /var/log/syslog | less', ['/var/log/syslog'])
        eq('path', 'open ~/.ssh/config or ./run.sh or ../lib/x', ['~/.ssh/config', './run.sh', '../lib/x'])
        eq('path', 'PATH=/usr/local/bin:/usr/bin --out=dist/app.js', ['/usr/local/bin', '/usr/bin', 'dist/app.js'])
        eq('path', 'cd /etc/nginx/ && ls /tmp', ['/etc/nginx/', '/tmp'])
        eq('path', 'in /home/me/project.', ['/home/me/project'])
        eq('path', '"/opt/app/config.yaml", (/srv/www)', ['/opt/app/config.yaml', '/srv/www'])
        eq('path', '/home/user/файл.txt /data/日本語/x', ['/home/user/файл.txt', '/data/日本語/x'])
        eq('path', '│/etc/passwd│', ['/etc/passwd'])
    })

    it('finds relative paths that look like one', () => {
        eq('path', 'modified:   src/model/screen.ts', ['src/model/screen.ts'])
        eq('path', 'new file: docs/README.md, test/a_b-c.test.ts', ['docs/README.md', 'test/a_b-c.test.ts'])
        eq('path', 'a/b/c and .github/workflows/ci.yml', ['a/b/c', '.github/workflows/ci.yml'])
        eq('path', 'pull docker.io/library/nginx', ['docker.io/library/nginx'])
    })

    it('ignores fractions, switches and words with a slash', () => {
        none('path', 'and/or', 'TCP/IP', '12/20/2026', '1/2', 'n/a', 'dir /s /b', 'application/json', 'origin/main', '/', '//', '// comment', 'a / b', '50/50/50', '1.2/3.4')
    })

    it('does not take a path out of a URL', () => {
        assert.deepEqual(find('https://example.com/a/b/c.html', ALL).map(x => [x.patternId, x.text]), [['url', 'https://example.com/a/b/c.html']])
    })
})

describe('win-path', () => {
    it('finds drive and network paths', () => {
        eq('win-path', 'cd C:\\Users\\me\\Documents\\file.txt', ['C:\\Users\\me\\Documents\\file.txt'])
        eq('win-path', 'at D:/src/app/main.cs.', ['D:/src/app/main.cs'])
        eq('win-path', 'copy \\\\fileserver\\share$\\folder\\a.zip C:\\Temp\\', ['\\\\fileserver\\share$\\folder\\a.zip', 'C:\\Temp\\'])
        eq('win-path', '(C:\\Windows\\System32)', ['C:\\Windows\\System32'])
        eq('win-path', 'PS C:\\Users\\me> dir', ['C:\\Users\\me'])
    })

    it('ignores drive letters alone and URLs', () => {
        none('win-path', 'C:', 'C:\\', 'https://example.com', 'abc:\\def', 'file://host/x', '\\\\server', 'a\\b\\c', '12:\\x')
    })
})

describe('path-line', () => {
    it('finds a file with a line, and a column', () => {
        eq('path-line', 'src/app.ts:12:5 - error TS2322', ['src/app.ts:12:5'])
        eq('path-line', 'panic at main.go:42', ['main.go:42'])
        eq('path-line', '  File /usr/lib/python3/x.py:7, in run', ['/usr/lib/python3/x.py:7'])
        eq('path-line', './a/b.rs:3:14: warning', ['./a/b.rs:3:14'])
        eq('path-line', 'C:\\src\\Program.cs(12,5): error CS1002', ['C:\\src\\Program.cs(12,5)'])
        eq('path-line', 'C:\\src\\app.ts:9:1', ['C:\\src\\app.ts:9:1'])
        eq('path-line', 'lib/util.ts(3,7): error', ['lib/util.ts(3,7)'])
    })

    it('ignores hosts with ports and times', () => {
        none('path-line', 'localhost:8080', '10.0.0.1:22', '12:30:45', 'foo:12', 'and/or:3', 'main.go:', 'main.go:x', 'main.go:12a', 'http://example.com:80', 'docker.io/library/nginx:1.25.3')
    })

    it('wins over the plain path when both are on', () => {
        assert.deepEqual(find('at src/app.ts:12:5', only('path', 'path-line')).map(x => x.text), ['src/app.ts:12:5'])
        assert.deepEqual(find('at src/app.ts:12:5', only('path')).map(x => x.text), ['src/app.ts'])
    })
})

describe('quoted', () => {
    it('is off by default', () => {
        assert.equal(BUILTIN_PATTERNS.find(x => x.id === 'quoted')!.enabledByDefault, false)
        assert.ok(!ALL.some(x => x.id === 'quoted'))
    })

    it('picks the inside of the quotes', () => {
        eq('quoted', 'say "hello world" and \'single one\' and `code here`', ['hello world', 'single one', 'code here'])
        eq('quoted', '"with \\" escaped"', ['with \\" escaped'])
        const [match] = find('x "ab" y', only('quoted'))
        assert.deepEqual(match.segments, [{ row: 0, startCol: 3, endCol: 5 }])
    })

    it('ignores empty and unfinished ones', () => {
        none('quoted', '""', '"  "', '"unfinished', 'don\'t and isn\'t', `"${'a'.repeat(301)}"`)
    })
})

describe('trimTrailing', () => {
    it('keeps balanced brackets', () => {
        assert.equal(trimTrailing('a(b)'), 4)
        assert.equal(trimTrailing('a(b))'), 4)
        assert.equal(trimTrailing('a.,;'), 1)
        assert.equal(trimTrailing('a]>'), 1)
        assert.equal(trimTrailing(''), 0)
    })
})

describe('every built-in pattern', () => {
    it('has the g and d flags and a unique id and priority', () => {
        for (const pattern of BUILTIN_PATTERNS) {
            for (const regex of pattern.regexes) {
                assert.ok(regex.global && regex.flags.includes('d'), pattern.id)
            }
        }
        assert.equal(new Set(BUILTIN_PATTERNS.map(x => x.id)).size, BUILTIN_PATTERNS.length)
        assert.equal(new Set(BUILTIN_PATTERNS.map(x => x.priority)).size, BUILTIN_PATTERNS.length)
    })

    it('stays fast on long hostile lines', () => {
        const everything = only(...BUILTIN_PATTERNS.map(x => x.id))
        const pieces = ['a', '/', ':', '.', '-', 'a/', 'a.', 'a:', 'a-', '1.', '0:', 'ab:', '\\', 'a\\', '"', '\'', '@', 'a@', 'a@a.', 'f0', 'arn:aws:', 'https://', 'C:\\a', '/a.', '~/', ' /a', 'bcdfgh-', 'x(1', 'a.b:1']
        for (const piece of pieces) {
            const line = piece.repeat(Math.ceil(8000 / piece.length))
            const started = Date.now()
            for (const pattern of everything) {
                for (const regex of pattern.regexes) {
                    regex.lastIndex = 0
                    let count = 0
                    while (regex.exec(line) && count++ < 20000) {
                        if (regex.lastIndex === 0) {
                            break
                        }
                    }
                }
            }
            assert.ok(Date.now() - started < 1500, `${JSON.stringify(piece)} took ${Date.now() - started} ms`)
        }
    })
})
