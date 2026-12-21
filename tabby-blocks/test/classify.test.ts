import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { Classification, OutputType, TypeSettings, classifyOutput, commandHint, effectiveType, pipelineWords, viewerTitle } from '../src/model/classify'

const ALL_ON: TypeSettings = { detectByContent: true, enabled: {} }

function typeOf (command: string, output: string, exitCode: number|null = 0, settings: TypeSettings = ALL_ON): OutputType {
    return effectiveType(classifyOutput(command, output, true, exitCode), settings)
}

const README = `# Project

Some text with a [link](https://example.com) and **bold** words.

## Install

- one
- two

\`\`\`sh
npm install
\`\`\`
`

const JSON_DOC = JSON.stringify({ name: 'x', items: [1, 2, 3], nested: { a: true } }, null, 2)

const GIT_DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1234567..89abcde 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 const a = 1
-const b = 2
+const b = 3
 export { a, b }
`

const HTTP = `HTTP/1.1 200 OK
Content-Type: application/json
Content-Length: 13

{"ok": true}
`

const KUBECTL = `NAME                     READY   STATUS    RESTARTS   AGE
web-6d4cf56db6-abcde     1/1     Running   0          5d
web-6d4cf56db6-fghij     1/1     Running   2          3h
db-0                     1/1     Running   0          12m
`

const PS_AUX = `USER               PID  %CPU %MEM      VSZ    RSS   TT  STAT STARTED      TIME COMMAND
artur            12345   0.0  0.1 410000  12000   ??  S     9:00AM   0:00.01 /usr/bin/foo --bar
root               101   1.5  0.3 420000  22000   ??  Ss    8:00AM   1:02.11 /sbin/launchd
artur              999  12.0  2.1 520000 122000 s001  R+   10:00AM   0:10.00 node server.js
`

const LS_L = `total 48
drwxr-xr-x  12 artur  staff   384 Dec 21 10:00 .
drwxr-xr-x   5 artur  staff   160 Dec 20 09:00 ..
-rw-r--r--   1 artur  staff  1067 Dec 21 10:00 README.md
-rw-r--r--   1 artur  staff  2048 Dec 21 10:00 package.json
`

const LS = `Applications	Desktop		Documents	Downloads
Library		Movies		Music		Pictures
Public		Sites		Projects	Zebra
`

const GIT_STATUS = `On branch main
Your branch is up to date with 'origin/main'.

Changes not staged for commit:
  (use "git add <file>..." to update what will be committed)
	modified:   src/index.ts

no changes added to commit (use "git add" and/or "git commit -a")
`

const TSC_ERRORS = `src/index.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.
src/other.ts(10,1): error TS2304: Cannot find name 'foo'.
`

const TOP = `top - 10:00:00 up 3 days,  2:01,  1 user,  load average: 0.10, 0.20, 0.30
Tasks: 200 total,   1 running, 199 sleeping,   0 stopped,   0 zombie
%Cpu(s):  1.0 us,  0.5 sy,  0.0 ni, 98.5 id,  0.0 wa,  0.0 hi,  0.0 si,  0.0 st

    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND
      1 root      20   0  167000  12000   8000 S   0.0   0.1   0:05.00 systemd
`

const LOG = `2024-12-21T10:00:00.123Z INFO  server started on :8080
2024-12-21T10:00:01.001Z WARN  slow request /api/x 1200ms
2024-12-21T10:00:02.500Z ERROR database timeout
2024-12-21T10:00:03.000Z INFO  retrying
`

const PSQL = ` id | name  | email
----+-------+-----------------
  1 | Alice | alice@example.com
  2 | Bob   | bob@example.com
(2 rows)
`

const MYSQL = `+----+-------+
| id | name  |
+----+-------+
|  1 | Alice |
|  2 | Bob   |
+----+-------+
`

const YAML = `# Configuration
server:
  port: 8080
  hosts:
    - a.example.com
    - b.example.com
logging:
  level: info
`

const SHELL = `#!/bin/sh
# Install the thing
set -e
- not really a list
echo "**hi**"
`

test('command hints win, and are confirmed by the output', () => {
    assert.equal(typeOf('cat README.md', README), 'markdown')
    assert.equal(typeOf('bat -p docs/guide.markdown', README), 'markdown')
    assert.equal(typeOf('head -n 20 README.md', 'Just text, no markup at all'), 'markdown', 'a .md file is Markdown even if this part has no markup')
    assert.equal(typeOf('git diff', GIT_DIFF), 'diff')
    assert.equal(typeOf('git --no-pager diff HEAD~1', GIT_DIFF), 'diff')
    assert.equal(typeOf('git log -p -1', `commit abc\nAuthor: x\n\n    msg\n\n${GIT_DIFF}`), 'diff')
    assert.equal(typeOf('diff -u a b', `--- a\t2024\n+++ b\t2024\n@@ -1 +1 @@\n-x\n+y\n`, 1), 'diff')
    assert.equal(typeOf('curl -si https://example.com', HTTP), 'http')
    assert.equal(typeOf('curl -v https://example.com', `* Trying 1.2.3.4\n> GET / HTTP/1.1\n> Host: x\n>\n< HTTP/1.1 200 OK\n< Content-Type: text/html\n<\n<html></html>`), 'http')
    assert.equal(typeOf('http GET example.com', HTTP), 'http')
    assert.equal(typeOf('jq . data.json', JSON_DOC), 'json')
    assert.equal(typeOf('jq -c .[] data.json', '{"a":1}\n{"a":2}\n'), 'json')
    assert.equal(typeOf('kubectl get pods', KUBECTL), 'table')
    assert.equal(typeOf('docker ps', 'CONTAINER ID   IMAGE   COMMAND   CREATED   STATUS   PORTS   NAMES\nabc123def456   nginx   "nginx"   2 hours ago   Up 2 hours   80/tcp   web\n'), 'table')
    assert.equal(typeOf('psql -c "select * from users"', PSQL), 'table')
    assert.equal(typeOf('mysql -e "select id, name from users"', MYSQL), 'table')
    assert.equal(typeOf('journalctl -u nginx', 'Dec 21 10:00:00 host nginx[12]: started\nDec 21 10:00:01 host nginx[12]: ready\n'), 'log')
    assert.equal(typeOf('tail -f /var/log/app.log', LOG), 'log')
    assert.equal(typeOf('cat data.csv', 'a,b,c\n1,2,3\n4,5,6\n'), 'table')
    assert.equal(typeOf('git diff | cat', GIT_DIFF), 'diff', 'a pager at the end changes nothing')
    assert.equal(typeOf('sudo -u web kubectl get pods', KUBECTL), 'table')
    assert.equal(typeOf('FOO=1 git diff', GIT_DIFF), 'diff')
})

test('a hint the output does not confirm is dropped', () => {
    assert.equal(typeOf('curl -i https://x', 'curl: (6) Could not resolve host: x', 6), 'error')
    assert.equal(typeOf('git diff --stat', ' src/a.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n'), 'plain')
    assert.equal(typeOf('kubectl get pods', 'No resources found in default namespace.\n'), 'plain')
    assert.equal(typeOf('jq -r .name data.json', 'alice\nbob\n'), 'plain')
    assert.equal(typeOf('bat README.md', '   1 │ # Project\n   2 │ \n   3 │ text\n'), 'plain', 'bat with line numbers is not raw Markdown')
    assert.equal(typeOf('git diff', ''), 'plain')
})

test('ordinary shell output stays plain', () => {
    assert.equal(typeOf('ls -l', LS_L), 'plain')
    assert.equal(typeOf('ls', LS), 'plain')
    assert.equal(typeOf('', LS), 'plain', 'a list of capitalised names without numbers is not a table')
    assert.equal(typeOf('', LS_L), 'plain')
    assert.equal(typeOf('git status', GIT_STATUS), 'plain')
    assert.equal(typeOf('', GIT_STATUS), 'plain')
    assert.equal(typeOf('top -b -n1', TOP), 'plain')
    assert.equal(typeOf('', TOP), 'plain')
    assert.equal(typeOf('cat config.yaml', YAML), 'plain')
    assert.equal(typeOf('cat install.sh', SHELL), 'plain')
    assert.equal(typeOf('echo hi', 'hi'), 'plain')
    assert.equal(typeOf('npm test', '> test\n> node --test\n\nok 1 - works\n# pass 1\n# fail 0\n'), 'plain')
    assert.equal(typeOf('make', '[1/3] Building CXX object a.o\n[2/3] Building CXX object b.o\n[3/3] Linking app\n'), 'plain')
    assert.equal(typeOf('git log --oneline', 'abc123 Fix things\ndef456 Add stuff\n'), 'plain')
})

test('content sniffing without a hint', () => {
    assert.equal(typeOf('./script', JSON_DOC), 'json')
    assert.equal(typeOf('./script', '{"level":"info","msg":"a"}\n{"level":"warn","msg":"b"}\n'), 'json', 'JSON lines before log')
    assert.equal(typeOf('./script', GIT_DIFF), 'diff')
    assert.equal(typeOf('./script', HTTP), 'http')
    assert.equal(typeOf('./script', README), 'markdown')
    assert.equal(typeOf('./script', KUBECTL), 'table')
    assert.equal(typeOf('ps aux', PS_AUX), 'table', 'ps aux is a real table')
    assert.equal(typeOf('./script', MYSQL), 'table')
    assert.equal(typeOf('./script', PSQL), 'table')
    assert.equal(typeOf('./script', LOG), 'log')
    assert.equal(typeOf('./script', '┌────┬──────┐\n│ id │ name │\n├────┼──────┤\n│ 1  │ a    │\n└────┴──────┘\n'), 'table')
    assert.equal(typeOf('./script', '[1, 2'), 'plain', 'too short a start of JSON')
    assert.equal(typeOf('./script', '[INFO] Building\n[INFO] Done'), 'plain', 'two lines are not enough for a log')
})

test('a truncated sample of a big JSON document is still JSON', () => {
    const big = JSON.stringify(Array.from({ length: 5000 }, (_, i) => ({ id: i, name: `item ${i}` })), null, 2)
    const sample = big.substring(0, 3000)
    assert.equal(effectiveType(classifyOutput('./dump', sample, false, 0), ALL_ON), 'json')
    assert.equal(effectiveType(classifyOutput('./dump', '{"a": tru', false, 0), ALL_ON), 'plain', 'tiny')
    assert.equal(effectiveType(classifyOutput('./dump', '{"a": x', false, 0), ALL_ON), 'plain', 'invalid')
})

test('errors: failed commands with error-looking output, only where nothing else fits', () => {
    assert.equal(typeOf('tsc', TSC_ERRORS, 2), 'error')
    assert.equal(typeOf('tsc', TSC_ERRORS, 0), 'plain', 'a successful command is not an error')
    assert.equal(typeOf('node x.js', 'Error: boom\n    at main (/x.js:3:9)\n    at Object.<anonymous> (/x.js:5:1)\n', 1), 'error')
    assert.equal(typeOf('python x.py', 'Traceback (most recent call last):\n  File "x.py", line 3, in <module>\nZeroDivisionError: division by zero\n', 1), 'error')
    assert.equal(typeOf('git status', 'fatal: not a git repository', 128), 'error', 'also for commands known to be plain')
    assert.equal(typeOf('./script', 'all good', 1), 'plain', 'failed, but nothing that looks like an error')
    assert.equal(typeOf('curl -i https://x/missing', 'HTTP/1.1 404 Not Found\nContent-Type: text/plain\n\nnot found', 22), 'http', 'the type wins over the error')
})

test('settings: disabled types and command hints only', () => {
    const c: Classification = classifyOutput('./script', JSON_DOC, true, 0)
    assert.equal(effectiveType(c, { detectByContent: false, enabled: {} }), 'plain')
    assert.equal(effectiveType(classifyOutput('jq .', JSON_DOC, true, 0), { detectByContent: false, enabled: {} }), 'json')
    assert.equal(effectiveType(c, { detectByContent: true, enabled: { json: false } }), 'plain')
    assert.equal(effectiveType(classifyOutput('tsc', TSC_ERRORS, true, 2), { detectByContent: true, enabled: { error: false } }), 'plain')
    assert.equal(effectiveType(classifyOutput('tsc', TSC_ERRORS, true, 2), { detectByContent: false, enabled: {} }), 'plain')
})

test('command lines are read like a shell would, roughly', () => {
    assert.deepEqual(pipelineWords('cat "my file.md" | less'), [['cat', 'my file.md'], ['less']])
    assert.deepEqual(pipelineWords('git diff 2>&1 | cat > out.txt'), [['git', 'diff'], ['cat']])
    assert.deepEqual(pipelineWords('env A=1 sudo -u x jq .'), [['jq', '.']])
    assert.equal(pipelineWords('make; git diff'), null)
    assert.equal(pipelineWords('a && b'), null)
    assert.equal(pipelineWords('sleep 9 &'), null)
    assert.equal(commandHint('git diff && echo done'), null, 'several commands: no hint')
    assert.equal(commandHint('kubectl get pods | grep web'), null, 'grep drops the header')
    assert.equal(commandHint('kubectl get pods -o json')?.type, 'json')
    assert.equal(commandHint('kubectl get pods -o yaml'), null)
    assert.equal(commandHint('docker inspect web')?.type, 'json')
    assert.equal(commandHint('curl https://x'), null, 'body only')
    assert.equal(commandHint('curl -sSL -o out https://x'), null, '-o takes a value; no i in it')
    assert.equal(commandHint('wget -S https://x')?.type, 'http')
    assert.equal(commandHint('/usr/bin/cat README.MD')?.type, 'markdown')
    assert.equal(commandHint('Get-Content README.md')?.type, 'markdown')
    assert.equal(commandHint('cat a.md b.json'), null, 'mixed files')
    assert.equal(commandHint('glow README.md'), null, 'glow prints rendered text, not Markdown')
    assert.equal(commandHint('ls -l')?.type, 'plain')
    assert.equal(commandHint('x'.repeat(100000)), null)
})

test('classification is fast on hostile input', () => {
    const nasty = [
        '['.repeat(60000),
        `${'a|'.repeat(30000)}\n`.repeat(3),
        `${'# '.repeat(30000)}\n`,
        `${' '.repeat(60000)}x\n`,
        `${'-'.repeat(60000)}\n`,
        `${'[a](' .repeat(15000)}\n`,
        `**${'*'.repeat(60000)}\n`,
        Array.from({ length: 200 }, () => `${'1 '.repeat(300)}`).join('\n'),
    ]
    for (const text of nasty) {
        const started = Date.now()
        classifyOutput('./x', text, false, 1)
        assert.ok(Date.now() - started < 500, `took ${Date.now() - started} ms`)
    }
})

test('a TSV file is a table by the columns it has on screen', () => {
    const c = classifyOutput('cat x.tsv', 'id      name\n1       Alice\n2       Bob\n', true, 0)
    assert.deepEqual([effectiveType(c, ALL_ON), c.delimited], ['table', 'tsv'])
    assert.equal(classifyOutput('cat x.csv', 'a,b\n1,2\n', true, 0).delimited, 'csv')
    assert.equal(typeOf('cat x.tsv', 'one\ntwo\n'), 'plain')
})

test('the viewer title holds the type and nothing else', () => {
    assert.equal(viewerTitle('table'), 'Output: Table')
    assert.equal(viewerTitle.length, 1)
})
