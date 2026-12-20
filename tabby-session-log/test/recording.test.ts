import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'
import { LogFile, applyRetention, prepareDirectory } from '../src/logFile'
import { Recording, RecordingOptions } from '../src/recording'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-session-log-test-'))
after(() => fs.rmSync(root, { recursive: true, force: true }))

let counter = 0
function newDir (): string {
    return path.join(root, `d${counter++}`)
}

function options (overrides: Partial<RecordingOptions> = {}): RecordingOptions {
    return {
        format: 'text',
        directory: newDir(),
        baseName: 'tab',
        title: 'Test tab',
        columns: 80,
        rows: 24,
        timestamps: false,
        redact: true,
        redactLineAfterPrompt: false,
        pauseInAltScreen: true,
        maxFileBytes: 0,
        flushInterval: 5,
        onError: error => { throw error },
        ...overrides,
    }
}

function body (file: string): string[] {
    // Without the header and the "stopped" line
    return fs.readFileSync(file, 'utf8').split('\n').slice(1, -2)
}

describe('recording to plain text', () => {
    it('writes rendered, redacted lines', async () => {
        const r = await Recording.start(options())
        r.feed(Buffer.from('\x1b[32mbob@web\x1b[0m:~$ echo hi\r\nhi\r\nexport TOKEN=abc123\r\nbob@web:~$ '))
        await r.stop()
        assert.equal(path.basename(r.path), 'tab.log')
        const text = fs.readFileSync(r.path, 'utf8')
        assert.match(text, /^\[session log\] Test tab, started \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}, output only\n/)
        assert.match(text, /\[session log\] stopped [^\n]+\n$/)
        assert.deepEqual(body(r.path), ['bob@web:~$ echo hi', 'hi', 'export TOKEN=[redacted]', 'bob@web:~$'])
    })

    it('redaction can be turned off, timestamps on', async () => {
        const r = await Recording.start(options({ redact: false, timestamps: true, now: () => new Date(2026, 11, 20, 9, 5, 7, 42).getTime() }))
        r.feed(Buffer.from('TOKEN=abc123\r\n'))
        await r.stop()
        assert.deepEqual(body(r.path), ['[2026-12-20 09:05:07.042] TOKEN=abc123'])
    })

    it('a character split between chunks is put together', async () => {
        const r = await Recording.start(options())
        const bytes = Buffer.from('Ünï 😀\r\n')
        for (const byte of bytes) {
            r.feed(Buffer.from([byte]))
        }
        await r.stop()
        assert.deepEqual(body(r.path), ['Ünï 😀'])
    })

    it('a secret split between chunks is still redacted', async () => {
        const r = await Recording.start(options())
        for (const chunk of ['Authoriz', 'ation: Bea', 'rer abc', 'def\r\n-----BEGIN RSA PRI', 'VATE KEY-----\r\nMIIEowIBAAKCAQEAxyz0123456789abcdefghijklmnopqrstuvwxyzABCD\r\nMIIEowIBAAKCAQEAxyz', '0123456789abcdefghijklmnopqrstuvwxyzABCD\r\nAAAA\r\n-----END RSA PRIV', 'ATE KEY-----\r\nok\r\n']) {
            r.feed(Buffer.from(chunk))
        }
        await r.stop()
        assert.deepEqual(body(r.path), ['Authorization: Bearer [redacted]', '[redacted private key]', 'ok'])
    })

    it('skips a full-screen program', async () => {
        const r = await Recording.start(options())
        r.feed(Buffer.from('$ top\r\n\x1b[?1049h\x1b[Hload 1.0\r\n\x1b[?1049l$ '))
        await r.stop()
        assert.deepEqual(body(r.path), ['$ top', '[session log] full-screen program: output not recorded until it exits', '$'])
    })

    it('ignores output after stop', async () => {
        const r = await Recording.start(options())
        await r.stop()
        r.feed(Buffer.from('late\r\n'))
        await r.stop()
        assert.equal(r.active, false)
        assert.ok(!fs.readFileSync(r.path, 'utf8').includes('late'))
    })

    it('stopSync writes what is queued', async () => {
        const r = await Recording.start(options({ flushInterval: 100000 }))
        r.feed(Buffer.from('one\r\ntwo'))
        r.stopSync()
        assert.deepEqual(body(r.path), ['one', 'two'])
    })
})

describe('recording to asciicast', () => {
    it('writes a header and output events, raw and unredacted', async () => {
        let now = 1796861149000
        const r = await Recording.start(options({ format: 'cast', columns: 100, rows: 30, now: () => now }))
        now += 1500
        r.feed(Buffer.from('\x1b[32mTOKEN=abc\x1b[0m\r\n'))
        now += 500
        r.resize(120, 40)
        r.resize(120, 40)
        r.feed(Buffer.from([0xf0, 0x9f]))
        r.feed(Buffer.from([0x98, 0x80]))
        await r.stop()
        assert.equal(path.basename(r.path), 'tab.cast')
        const lines = fs.readFileSync(r.path, 'utf8').trimEnd().split('\n').map(x => JSON.parse(x))
        assert.deepEqual(lines, [
            { version: 2, width: 100, height: 30, timestamp: 1796861149, title: 'Test tab', env: { TABBY_SESSION_LOG: '1' } },
            [1.5, 'o', '\x1b[32mTOKEN=abc\x1b[0m\r\n'],
            [2, 'r', '120x40'],
            [2, 'o', '😀'],
        ])
    })

    it('never writes input events', async () => {
        const r = await Recording.start(options({ format: 'cast' }))
        r.feed(Buffer.from('x'))
        await r.stop()
        assert.ok(!fs.readFileSync(r.path, 'utf8').includes('"i"'))
        // There is no method that takes input at all
        assert.deepEqual(Object.getOwnPropertyNames(Recording.prototype).filter(x => /input|typed|key/i.test(x)), [])
    })

    it('a rotated part stands on its own', async () => {
        let now = 1000000
        const r = await Recording.start(options({ format: 'cast', maxFileBytes: 200, now: () => now }))
        for (let i = 0; i < 6; i++) {
            now += 1000
            r.feed(Buffer.from('x'.repeat(60)))
        }
        await r.stop()
        assert.ok(r.paths.length >= 2)
        assert.equal(path.basename(r.paths[1]), 'tab.part2.cast')
        for (const file of r.paths) {
            const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(x => JSON.parse(x))
            assert.equal(lines[0].version, 2)
            assert.ok(lines.length >= 2)
            assert.ok(lines[1][0] <= 1, 'the clock of a part starts at zero')
        }
    })
})

describe('log files', () => {
    it('are created for the owner only, in an owner-only folder', { skip: process.platform === 'win32' }, async () => {
        const r = await Recording.start(options())
        await r.stop()
        assert.equal(fs.statSync(r.path).mode & 0o777, 0o600)
        assert.equal(fs.statSync(path.dirname(r.path)).mode & 0o777, 0o700)
    })

    it('never overwrite: a taken name gets a number', async () => {
        const directory = newDir()
        fs.mkdirSync(directory)
        fs.writeFileSync(path.join(directory, 'tab.log'), 'precious')
        const r = await Recording.start(options({ directory }))
        r.feed(Buffer.from('new\r\n'))
        await r.stop()
        assert.equal(path.basename(r.path), 'tab-2.log')
        assert.equal(fs.readFileSync(path.join(directory, 'tab.log'), 'utf8'), 'precious')
    })

    it('never follow a symlink, dangling or not', { skip: process.platform === 'win32' }, async () => {
        const directory = newDir()
        fs.mkdirSync(directory)
        const target = path.join(root, 'victim.txt')
        fs.writeFileSync(target, 'victim')
        fs.symlinkSync(target, path.join(directory, 'tab.log'))
        fs.symlinkSync(path.join(root, 'does-not-exist'), path.join(directory, 'tab-2.log'))
        const r = await Recording.start(options({ directory }))
        r.feed(Buffer.from('data\r\n'))
        await r.stop()
        assert.equal(path.basename(r.path), 'tab-3.log')
        assert.equal(fs.readFileSync(target, 'utf8'), 'victim')
        assert.equal(fs.existsSync(path.join(root, 'does-not-exist')), false)
    })

    it('refuse a relative folder and a file in place of the folder', async () => {
        await assert.rejects(prepareDirectory('logs'), /absolute/)
        const file = path.join(root, 'plain-file')
        fs.writeFileSync(file, '')
        await assert.rejects(Recording.start(options({ directory: file })))
    })

    it('refuse a name that leads out of the folder', async () => {
        await assert.rejects(Recording.start(options({ baseName: '../escape' })), /outside/)
        await assert.rejects(Recording.start(options({ baseName: 'sub/escape' })), /outside/)
        assert.equal(fs.existsSync(path.join(root, 'escape.log')), false)
    })

    it('rotate at the size limit, on a line boundary', async () => {
        const r = await Recording.start(options({ maxFileBytes: 300 }))
        for (let i = 0; i < 20; i++) {
            r.feed(Buffer.from(`line ${i} ${'x'.repeat(40)}\r\n`))
        }
        await r.stop()
        assert.ok(r.paths.length >= 3, `${r.paths.length} files`)
        assert.deepEqual(r.paths.slice(0, 3).map(x => path.basename(x)), ['tab.log', 'tab.part2.log', 'tab.part3.log'])
        let all: string[] = []
        for (const file of r.paths) {
            const text = fs.readFileSync(file, 'utf8')
            assert.ok(Buffer.byteLength(text) <= 300 + 60)
            assert.ok(text.endsWith('\n'))
            all = all.concat(text.split('\n').filter(x => x.startsWith('line ')))
        }
        assert.match(fs.readFileSync(r.paths[1], 'utf8'), /^\[session log\] Test tab, part 2, started/)
        assert.deepEqual(all.map(x => x.split(' ')[1]), Array.from({ length: 20 }, (_, i) => String(i)))
    })

    it('drop output when the disk is behind, and say so in the file', async () => {
        const r = await Recording.start(options({ maxPendingBytes: 1000, flushInterval: 100000 }))
        // Nothing is written until the flush, so the queue fills up
        for (let i = 0; i < 100; i++) {
            r.feed(Buffer.from(`${'a'.repeat(99)}\n`))
        }
        await r.flush()
        r.feed(Buffer.from('after\n'))
        await r.stop()
        const lines = body(r.path)
        const kept = lines.filter(x => x.startsWith('aaa')).length
        assert.ok(kept >= 10 && kept < 15, `${kept} lines kept`)
        const marker = lines.find(x => x.includes('not recorded'))
        assert.equal(marker, `[session log] ${(100 - kept) * 100} bytes of output were not recorded: the disk could not keep up`)
        assert.equal(lines[lines.length - 1], 'after')
        assert.equal(lines.indexOf(marker!), kept)
    })

    it('report a write error once and stop', async () => {
        const errors: Error[] = []
        const file = await LogFile.open({
            directory: newDir(), baseName: 'x', extension: 'log', maxPendingBytes: 1000, header: '', flushInterval: 1,
            dropMarker: () => '', onError: e => errors.push(e),
        })
        // Pull the file out from under the writer
        await (file as any).handle.close()
        file.write(Buffer.from('a'))
        await file.flush()
        file.write(Buffer.from('b'))
        await file.flush()
        assert.equal(errors.length, 1)
        assert.equal(file.active, false)
        assert.equal(file.accepts(), false)
        await file.close()
    })
})

describe('closing while the window goes away', () => {
    function open (directory: string, errors: Error[]): Promise<LogFile> {
        return LogFile.open({
            directory, baseName: 'x', extension: 'log', maxPendingBytes: 1 << 30, header: 'H\n', flushInterval: 100000,
            dropMarker: () => '', onError: e => errors.push(e),
        })
    }

    it('keeps the order when a write is under way', async () => {
        const errors: Error[] = []
        const file = await open(newDir(), errors)
        const big = Buffer.alloc(24 * 1024 * 1024, 'A')
        file.write(big)
        ;(file as any).pump()
        assert.ok((file as any).callEnd >= 0, 'the write is under way')
        file.write(Buffer.from('tail-1\n'))
        file.write(Buffer.from('tail-2\n'))
        file.closeSync()
        // Synchronously complete: nothing below waits for the event loop
        const data = fs.readFileSync(file.path)
        assert.equal(data.length, 2 + big.length + 14)
        assert.equal(data.subarray(0, 2).toString(), 'H\n')
        assert.equal(data.subarray(data.length - 14).toString(), 'tail-1\ntail-2\n')
        assert.ok(data.subarray(2, 2 + big.length).every(x => x === 0x41))
        await new Promise(resolve => setTimeout(resolve, 50))
        assert.deepEqual(errors, [])
        assert.equal(fs.readFileSync(file.path).length, data.length)
    })

    it('finishes a pending rotation instead of failing with "The log file is closed"', async () => {
        const errors: Error[] = []
        const file = await open(newDir(), errors)
        file.write(Buffer.from('one\n'))
        file.rotate('H2\n')
        file.write(Buffer.from('two\n'))
        file.rotate('H3\n')
        file.write(Buffer.from('three\n'))
        ;(file as any).pump()
        file.write(Buffer.from('four\n'))
        file.closeSync()
        assert.deepEqual(file.paths.map(x => path.basename(x)), ['x.log', 'x.part2.log', 'x.part3.log'])
        assert.deepEqual(file.paths.map(x => fs.readFileSync(x, 'utf8')), ['H\none\n', 'H2\ntwo\n', 'H3\nthree\nfour\n'])
        await new Promise(resolve => setTimeout(resolve, 50))
        assert.deepEqual(errors, [])
        assert.deepEqual(file.paths.map(x => fs.readFileSync(x, 'utf8')), ['H\none\n', 'H2\ntwo\n', 'H3\nthree\nfour\n'])
    })

    it('stopSync during an unfinished stop() still writes the tail (tab closed, then window closed)', async () => {
        const r = await Recording.start(options({ flushInterval: 100000 }))
        r.feed(Buffer.from('one\r\nlast words'))
        const stopping = r.stop()
        // What the service does on beforeunload for recordings that are still closing
        r.stopSync()
        assert.deepEqual(body(r.path), ['one', 'last words'])
        await stopping
        assert.deepEqual(body(r.path), ['one', 'last words'])
    })

    it('a failed header write leaves no file and no path behind', async () => {
        const directory = newDir()
        const realOpen = fs.promises.open
        let created = ''
        ;(fs.promises as any).open = async (file: string, ...rest: any[]) => {
            const handle = await (realOpen as any)(file, ...rest)
            created = file
            handle.write = async () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }) }
            return handle
        }
        try {
            await assert.rejects(open(directory, []), /ENOSPC/)
        } finally {
            (fs.promises as any).open = realOpen
        }
        assert.equal(path.basename(created), 'x.log')
        assert.deepEqual(fs.readdirSync(directory), [])
        // The name is free again
        const file = await open(directory, [])
        assert.deepEqual(file.paths.map(x => path.basename(x)), ['x.log'])
        await file.close()
    })
})

describe('retention on disk', () => {
    it('deletes only old log files, and only when asked', async () => {
        const directory = newDir()
        fs.mkdirSync(directory)
        const old = new Date(Date.now() - 40 * 24 * 3600 * 1000)
        const castHead = '{"version":2,"width":80,"height":24,"env":{"TABBY_SESSION_LOG":"1"}}\n'
        const contents: Record<string, string> = {
            'old.log': '[session log] tab, started\n',
            'old.cast': castHead,
            'old.txt': '[session log] not a log by name\n',
            'active.log': '[session log] tab, started\n',
            // Not ours: an application log and someone's asciinema recording that live in the same folder
            'nginx.log': '10.0.0.1 - - "GET /" 200\n',
            'demo.cast': '{"version": 2, "width": 80, "height": 24}\n',
            'empty.log': '',
        }
        for (const [name, content] of Object.entries(contents)) {
            fs.writeFileSync(path.join(directory, name), content)
            fs.utimesSync(path.join(directory, name), old, old)
        }
        fs.writeFileSync(path.join(directory, 'new.log'), '[session log] tab, started\n')
        fs.mkdirSync(path.join(directory, 'dir.log'))
        if (process.platform !== 'win32') {
            fs.writeFileSync(path.join(root, 'linked'), '[session log] linked\n')
            fs.utimesSync(path.join(root, 'linked'), old, old)
            fs.symlinkSync(path.join(root, 'linked'), path.join(directory, 'link.log'))
        }
        const inUse = [path.join(directory, 'active.log')]
        assert.deepEqual(await applyRetention(directory, { retentionDays: 0, maxTotalBytes: 0, inUse }), [])
        assert.deepEqual((await applyRetention(directory, { retentionDays: 30, maxTotalBytes: 0, inUse })).sort(), ['old.cast', 'old.log'])
        assert.deepEqual(fs.readdirSync(directory).filter(x => x !== 'link.log').sort(), ['active.log', 'demo.cast', 'dir.log', 'empty.log', 'new.log', 'nginx.log', 'old.txt'])
        // A size limit counts and deletes our files only: 1 byte allowed, the foreign files stay
        assert.deepEqual(await applyRetention(directory, { retentionDays: 0, maxTotalBytes: 1, inUse }), ['new.log'])
        assert.ok(fs.existsSync(path.join(directory, 'nginx.log')) && fs.existsSync(path.join(directory, 'demo.cast')))
        if (process.platform !== 'win32') {
            assert.ok(fs.existsSync(path.join(root, 'linked')))
            assert.ok(fs.lstatSync(path.join(directory, 'link.log')).isSymbolicLink())
        }
    })
})
