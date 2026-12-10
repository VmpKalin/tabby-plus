import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { ConflictAction, ConflictInfo, ConflictPolicy, availableActions, findFreeName, numberedName } from '../src/queue/conflict.ts'
import { expandItems } from '../src/queue/expand.ts'
import { CancelSignal, TransferCancelled, TransferQueue } from '../src/queue/transferQueue.ts'
import { FileEntry } from '../src/listing.ts'
import { replaceFile } from '../src/transfer/publish.ts'
import { drainExecChannel } from '../src/transfer/exec.ts'
import { ChecksumMode, FileJob, PART_SUFFIX, RemoteApi, SFTP_APPEND, SFTP_CREATE, SFTP_TRUNCATE, TransferEngine } from '../src/transfer/engine.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-sftp-plus-test-'))
after(() => fs.rmSync(work, { recursive: true, force: true }))

function info (extra: Partial<ConflictInfo>): ConflictInfo {
    return { name: 'f', direction: 'download', sourceSize: 100, targetSize: null, partSize: null, ...extra }
}

describe('conflicts', () => {
    it('offers actions that fit the situation', () => {
        assert.deepEqual(availableActions(info({})), [])
        assert.deepEqual(availableActions(info({ targetSize: 5 })), ['overwrite', 'skip', 'rename'])
        assert.deepEqual(availableActions(info({ partSize: 40 })), ['resume', 'overwrite', 'skip'])
        assert.deepEqual(availableActions(info({ targetSize: 5, partSize: 40 })), ['resume', 'overwrite', 'skip', 'rename'])
        assert.deepEqual(availableActions(info({ partSize: 0 })), [], 'an empty partial file is simply replaced')
        assert.deepEqual(availableActions(info({ partSize: 100 })), [], 'so is one that is not smaller than the source')
        assert.deepEqual(availableActions(info({ partSize: 150, targetSize: 1 })), ['overwrite', 'skip', 'rename'])
    })

    it('asks once when the answer applies to all', async () => {
        let asked = 0
        const policy = new ConflictPolicy(async () => {
            asked++
            return { action: 'overwrite', applyToAll: true }
        })
        assert.equal(await policy.resolve(info({ targetSize: 1 })), 'overwrite')
        assert.equal(await policy.resolve(info({ targetSize: 2 })), 'overwrite')
        assert.equal(await policy.resolve(info({})), null, 'no conflict, no action')
        assert.equal(asked, 1)
        policy.reset()
        await policy.resolve(info({ targetSize: 1 }))
        assert.equal(asked, 2)
    })

    it('shows one dialog at a time and lets a waiting job use an "apply to all" answer', async () => {
        let open = 0
        let maxOpen = 0
        let asked = 0
        let answer: (value: { action: ConflictAction, applyToAll: boolean }) => void = () => null
        const policy = new ConflictPolicy(() => {
            asked++
            maxOpen = Math.max(maxOpen, ++open)
            return new Promise(resolve => {
                answer = value => {
                    open--
                    resolve(value)
                }
            })
        })
        const first = policy.resolve(info({ targetSize: 1 }))
        const second = policy.resolve(info({ targetSize: 2 }))
        await new Promise(resolve => setImmediate(resolve))
        answer({ action: 'skip', applyToAll: true })
        assert.deepEqual(await Promise.all([first, second]), ['skip', 'skip'])
        assert.equal(asked, 1)
        assert.equal(maxOpen, 1)
    })

    it('"resume all" leaves complete files alone and asks again only when it has to', async () => {
        const answers: ConflictAction[] = ['resume', 'rename']
        const policy = new ConflictPolicy(async () => ({ action: answers.shift()!, applyToAll: true }))
        assert.equal(await policy.resolve(info({ partSize: 10 })), 'resume')
        assert.equal(await policy.resolve(info({ targetSize: 100 })), 'skip')
        assert.equal(answers.length, 1)
    })

    it('a remembered answer that does not apply asks again', async () => {
        const answers: ConflictAction[] = ['rename', 'overwrite']
        const policy = new ConflictPolicy(async () => ({ action: answers.shift()!, applyToAll: true }))
        assert.equal(await policy.resolve(info({ targetSize: 1 })), 'rename')
        assert.equal(await policy.resolve(info({ partSize: 10 })), 'overwrite', '"rename" is not offered for a lone partial file')
    })

    it('a dismissed dialog decides nothing, and a failing prompt does not block the next one', async () => {
        let calls = 0
        const policy = new ConflictPolicy(async () => {
            if (++calls === 1) {
                throw new Error('modal broke')
            }
            return null
        })
        await assert.rejects(policy.resolve(info({ targetSize: 1 })), /modal broke/)
        assert.equal(await policy.resolve(info({ targetSize: 1 })), null)
    })

    it('finds free names', async () => {
        assert.equal(numberedName('report.txt', 2), 'report (2).txt')
        assert.equal(numberedName('archive.tar.gz', 1), 'archive (1).tar.gz')
        assert.equal(numberedName('.bashrc', 1), '.bashrc (1)')
        const taken = new Set(['a (1).txt', 'a (2).txt'])
        assert.equal(await findFreeName('a.txt', async name => taken.has(name)), 'a (3).txt')
    })
})

function file (p: string, size = 1, extra: Partial<FileEntry> = {}): FileEntry {
    return { name: path.posix.basename(p), path: p, isDirectory: false, isSymlink: false, size, modified: 1000, mode: 0o644, ...extra }
}

function dir (p: string, extra: Partial<FileEntry> = {}): FileEntry {
    return { ...file(p, 0, extra), isDirectory: true, mode: 0o755 }
}

describe('expandItems', () => {
    const tree: Record<string, FileEntry[]> = {
        '/src/proj': [file('/src/proj/a.txt', 10), dir('/src/proj/lib'), dir('/src/proj/empty'), file('/src/proj/link', 7, { isSymlink: true })],
        '/src/proj/lib': [file('/src/proj/lib/b.txt', 20), dir('/src/proj/lib/deep'), dir('/src/proj/lib/loop', { isSymlink: true }), file('/src/proj/lib/dead', 0, { isSymlink: true, broken: true })],
        '/src/proj/lib/deep': [file('/src/proj/lib/deep/c:d.txt', 30)],
        '/src/proj/empty': [],
    }
    const source = {
        list: async (directory: string) => {
            if (!(directory in tree)) {
                throw new Error('Permission denied')
            }
            return tree[directory]
        },
    }

    it('plans directories parents-first and maps every file to its destination', async () => {
        const plan = await expandItems([dir('/src/proj'), file('/src/top.bin', 5)], 'C:\\dst', source, {
            joinTarget: (d, n) => path.win32.join(d, n),
            targetName: name => name.replace(/:/g, '_'),
        })
        assert.deepEqual(plan.directories, ['C:\\dst\\proj', 'C:\\dst\\proj\\lib', 'C:\\dst\\proj\\empty', 'C:\\dst\\proj\\lib\\deep'])
        assert.deepEqual(plan.files.map(f => [f.source, f.target, f.name, f.size]), [
            ['/src/top.bin', 'C:\\dst\\top.bin', 'top.bin', 5],
            ['/src/proj/a.txt', 'C:\\dst\\proj\\a.txt', 'proj/a.txt', 10],
            ['/src/proj/link', 'C:\\dst\\proj\\link', 'proj/link', 7],
            ['/src/proj/lib/b.txt', 'C:\\dst\\proj\\lib\\b.txt', 'proj/lib/b.txt', 20],
            ['/src/proj/lib/deep/c:d.txt', 'C:\\dst\\proj\\lib\\deep\\c_d.txt', 'proj/lib/deep/c_d.txt', 30],
        ])
        assert.equal(plan.totalBytes, 72)
        assert.deepEqual(plan.skipped.map(x => x.path), ['/src/proj/lib/loop', '/src/proj/lib/dead'])
        for (const directory of plan.directories) {
            const parent = path.win32.dirname(directory)
            assert.ok(parent === 'C:\\dst' || plan.directories.indexOf(parent) < plan.directories.indexOf(directory))
        }
    })

    it('follows a linked folder the user picked, reports unreadable folders, and can be cancelled', async () => {
        const plan = await expandItems([dir('/src/proj/lib/deep', { isSymlink: true }), dir('/src/secret')], '/dst', source, { joinTarget: path.posix.join })
        assert.deepEqual(plan.files.map(f => f.target), ['/dst/deep/c:d.txt'])
        assert.deepEqual(plan.skipped, [{ path: '/src/secret', reason: 'Permission denied' }])
        await assert.rejects(expandItems([dir('/src/proj')], '/dst', source, { joinTarget: path.posix.join, isCancelled: () => true }), /Cancelled/)
    })

    it('handles a deep tree without recursion', async () => {
        const depth = 3000
        const deep = { list: async (d: string) => d.split('/').length - 1 < depth ? [dir(`${d}/n`)] : [file(`${d}/leaf`, 1)] }
        const plan = await expandItems([dir('/n')], '/t', deep, { joinTarget: path.posix.join })
        assert.equal(plan.directories.length, depth)
        assert.equal(plan.files.length, 1)
    })
})

describe('replaceFile', () => {
    function fakeFs (files: string[], canOverwrite: boolean) {
        const present = new Set(files)
        const log: string[] = []
        return {
            present,
            log,
            ops: {
                rename: async (from: string, to: string) => {
                    log.push(`rename ${from} ${to}`)
                    if (!present.has(from) || present.has(to) && !canOverwrite) {
                        throw new Error('Failure')
                    }
                    present.delete(from)
                    present.add(to)
                },
                exists: async (p: string) => present.has(p),
                unlink: async (p: string) => {
                    log.push(`unlink ${p}`)
                    present.delete(p)
                },
            },
        }
    }

    it('renames directly when nothing is in the way or the server overwrites', async () => {
        const a = fakeFs(['f.part'], false)
        await replaceFile(a.ops, 'f.part', 'f', 'f.bak')
        assert.deepEqual([...a.present], ['f'])
        const b = fakeFs(['f.part', 'f'], true)
        await replaceFile(b.ops, 'f.part', 'f', 'f.bak')
        assert.deepEqual(b.log, ['rename f.part f'])
    })

    it('moves the old file aside first when the server refuses to overwrite', async () => {
        const a = fakeFs(['f.part', 'f'], false)
        await replaceFile(a.ops, 'f.part', 'f', 'f.bak')
        assert.deepEqual(a.log, ['rename f.part f', 'rename f f.bak', 'rename f.part f', 'unlink f.bak'])
        assert.deepEqual([...a.present], ['f'])
    })

    it('does not touch the old file when the rename failed for another reason', async () => {
        const a = fakeFs(['f'], false)
        await assert.rejects(replaceFile(a.ops, 'f.part', 'f', 'f.bak'))
        assert.deepEqual(a.log, ['rename f.part f'])
        assert.deepEqual([...a.present], ['f'])
    })

    it('puts the old file back when the second rename fails', async () => {
        const a = fakeFs(['f.part', 'f'], false)
        const rename = a.ops.rename
        let calls = 0
        a.ops.rename = async (from, to) => {
            if (++calls === 3) {
                throw new Error('connection lost')
            }
            return rename(from, to)
        }
        await assert.rejects(replaceFile(a.ops, 'f.part', 'f', 'f.bak'), /connection lost/)
        assert.deepEqual([...a.present].sort(), ['f', 'f.part'])
    })
})

describe('drainExecChannel', () => {
    function channel () {
        const data: ((chunk: Uint8Array) => void)[] = []
        const closed: (() => void)[] = []
        let closeCalls = 0
        let unsubscribed = 0
        const subscribable = (list: any[], onComplete = false) => ({
            subscribe: (observer: any) => {
                list.push(onComplete ? observer.complete : observer.next)
                return { unsubscribe: () => { unsubscribed++ } }
            },
        })
        return {
            api: { data$: subscribable(data), closed$: subscribable(closed), close: async () => { closeCalls++ } },
            completing: { data$: subscribable(data), closed$: subscribable(closed, true), close: async () => { closeCalls++ } },
            emit: (text: string) => data.forEach(f => f(Buffer.from(text))),
            close: () => closed.forEach(f => f()),
            closeCalls: () => closeCalls,
            unsubscribed: () => unsubscribed,
        }
    }

    it('streams stdout until the channel closes', async () => {
        const c = channel()
        const out: string[] = []
        const done = drainExecChannel(c.api, chunk => out.push(Buffer.from(chunk).toString()))
        c.emit('ab')
        c.emit('cd')
        c.close()
        c.emit('late')
        await done
        assert.deepEqual(out, ['ab', 'cd'])
        assert.equal(c.unsubscribed(), 2)
    })

    it('ends when the event stream completes because the connection dropped', async () => {
        const c = channel()
        const done = drainExecChannel(c.completing, () => null)
        c.close()
        await done
    })

    it('closes the channel and rejects on cancel', async () => {
        const c = channel()
        const signal = new CancelSignal()
        const done = drainExecChannel(c.api, () => null, signal)
        signal.cancel()
        await assert.rejects(done, TransferCancelled)
        assert.equal(c.closeCalls(), 1)
    })
})

/** An SFTP server in memory, with switches for the behaviours the engine has to survive */
class FakeRemote implements RemoteApi {
    files = new Map<string, Buffer>()
    modes = new Map<string, number>()
    canOffsetRead = true
    hasSha256 = true
    honoursAppend = true
    renameOverwrites = false
    execLog: string[] = []
    /** Fail reads/writes once this many bytes have gone through */
    failAfter = Infinity
    private moved = 0

    private count (bytes: number): void {
        this.moved += bytes
        if (this.moved > this.failAfter) {
            this.failAfter = Infinity
            this.moved = 0
            throw new Error('UnexpectedBehavior("session closed")')
        }
    }

    async open (p: string, flags: number) {
        if (flags & SFTP_CREATE || flags & SFTP_TRUNCATE) {
            if (flags & SFTP_TRUNCATE || !this.files.has(p)) {
                this.files.set(p, Buffer.alloc(0))
            }
        }
        if (!this.files.has(p)) {
            throw new Error('Status(Status { id: 1, status_code: NoSuchFile, error_message: "No such file", language_tag: "" })')
        }
        let position = 0
        const append = !!(flags & SFTP_APPEND) && this.honoursAppend
        return {
            read: async () => {
                const chunk = this.files.get(p)!.subarray(position, position + 1000)
                this.count(chunk.length)
                position += chunk.length
                return chunk
            },
            write: async (chunk: Uint8Array) => {
                this.count(chunk.length)
                const current = this.files.get(p)!
                const at = append ? current.length : position
                const next = Buffer.alloc(Math.max(current.length, at + chunk.length))
                current.copy(next)
                Buffer.from(chunk).copy(next, at)
                this.files.set(p, next)
                position = at + chunk.length
            },
            close: async () => undefined,
        }
    }

    async stat (p: string) {
        const content = this.files.get(p)
        if (!content) {
            throw new Error('Status(Status { id: 2, status_code: NoSuchFile, error_message: "No such file", language_tag: "" })')
        }
        return { size: content.length, mode: this.modes.get(p) ?? 0o100644, isDirectory: false, modified: 1700000000000 }
    }

    async rename (from: string, to: string) {
        if (!this.files.has(from) || this.files.has(to) && !this.renameOverwrites) {
            throw new Error('Status(Status { id: 3, status_code: Failure, error_message: "Failure", language_tag: "" })')
        }
        this.files.set(to, this.files.get(from)!)
        this.files.delete(from)
        if (this.modes.has(from)) {
            this.modes.set(to, this.modes.get(from)!)
            this.modes.delete(from)
        }
    }

    async unlink (p: string) {
        this.files.delete(p)
    }

    async chmod (p: string, mode: number) {
        this.modes.set(p, mode)
    }

    async exec (command: string, onData: (chunk: Uint8Array) => void) {
        this.execLog.push(command)
        const read = /^tail -c \+(\d+) '(.*)' \| head -c (\d+)$/.exec(command)
        if (read) {
            const start = parseInt(read[1]) - 1
            const data = this.files.get(read[2])!.subarray(start, start + parseInt(read[3]))
            for (let i = 0; i < data.length; i += 700) {
                this.count(Math.min(700, data.length - i))
                onData(data.subarray(i, i + 700))
            }
            return
        }
        const sum = /^sha256sum '(.*)'$/.exec(command)
        if (sum) {
            onData(Buffer.from(`${crypto.createHash('sha256').update(this.files.get(sum[1])!).digest('hex')}  ${sum[1]}\n`))
        }
    }

    async capabilities () {
        return { offsetRead: this.canOffsetRead, sha256: this.hasSha256 }
    }
}

function setup (answers: ConflictAction[] = [], checksum: ChecksumMode = 'resumed') {
    const remote = new FakeRemote()
    const asked: ConflictInfo[] = []
    const conflicts = new ConflictPolicy(async conflict => {
        asked.push(conflict)
        const action = answers.shift()
        return action ? { action, applyToAll: false } : null
    })
    const engine = new TransferEngine({ remote: () => remote, conflicts, checksum: () => checksum, localHasModes: true })
    const queue = new TransferQueue<FileJob>(engine.run, { concurrency: 1 })
    const directory = fs.mkdtempSync(path.join(work, 'case-'))
    const run = async (payload: FileJob) => {
        const [job] = queue.add([{ name: path.basename(payload.target), size: 0, payload }])
        await queue.whenIdle()
        return job
    }
    return { remote, asked, queue, run, directory }
}

const content = crypto.randomBytes(10_000)
const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex')

describe('TransferEngine downloads', () => {
    it('writes to .part, verifies the size and renames', async () => {
        const t = setup()
        t.remote.files.set('/r/a.bin', content)
        t.remote.modes.set('/r/a.bin', 0o100600)
        const target = path.join(t.directory, 'a.bin')
        let doneAt = ''
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target, onDone: p => { doneAt = p } })
        assert.equal(job.state, 'done', job.error)
        assert.equal(job.size, content.length)
        assert.equal(job.note, 'Size verified')
        assert.deepEqual(fs.readFileSync(target), content)
        assert.equal(fs.existsSync(target + PART_SUFFIX), false)
        assert.equal(doneAt, target)
        assert.equal(fs.statSync(target).mtimeMs, 1700000000000)
        if (process.platform !== 'win32') {
            assert.equal(fs.statSync(target).mode & 0o777, 0o600)
        }
        assert.equal(t.asked.length, 0)
    })

    it('keeps the .part when the connection drops and resumes it from the offset', async () => {
        const t = setup(['resume'])
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        t.remote.failAfter = 4000
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(job.state, 'failed')
        assert.equal(fs.statSync(target + PART_SUFFIX).size, 4000)
        assert.equal(fs.existsSync(target), false)

        t.queue.retry(job.id)
        await t.queue.whenIdle()
        assert.equal(job.state, 'done', job.error)
        assert.deepEqual(t.asked.map(x => [x.partSize, x.targetSize]), [[4000, null]])
        assert.equal(t.remote.execLog[0], `tail -c +4001 '/r/a.bin' | head -c 6000`)
        assert.deepEqual(fs.readFileSync(target), content)
        assert.equal(job.note, 'Resumed at 40% (3.9 KB), SHA-256 verified')
    })

    it('starts over when the server cannot read from an offset', async () => {
        const t = setup(['resume'])
        t.remote.canOffsetRead = false
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        fs.writeFileSync(target + PART_SUFFIX, Buffer.alloc(4000, 1))
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(job.state, 'done', job.error)
        assert.deepEqual(fs.readFileSync(target), content)
        assert.match(job.note!, /cannot resume downloads: started over/)
        assert.deepEqual(t.remote.execLog, [])
    })

    it('detects a resumed download that does not match the source and removes the bad .part', async () => {
        const t = setup(['resume'])
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        fs.writeFileSync(target + PART_SUFFIX, Buffer.alloc(4000, 1))
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(job.state, 'failed')
        assert.match(job.error!, /Checksum mismatch/)
        assert.equal(fs.existsSync(target + PART_SUFFIX), false)
        assert.equal(fs.existsSync(target), false)
    })

    it('without sha256sum a resumed download is only size-verified, and says so', async () => {
        const t = setup(['resume'])
        t.remote.hasSha256 = false
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        fs.writeFileSync(target + PART_SUFFIX, content.subarray(0, 2500))
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(job.state, 'done', job.error)
        assert.equal(job.note, 'Resumed at 25% (2.4 KB), Size verified')
        assert.deepEqual(fs.readFileSync(target), content)
    })

    it('fails on a short offset read instead of producing a truncated file', async () => {
        const t = setup(['resume'])
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        fs.writeFileSync(target + PART_SUFFIX, content.subarray(0, 2000))
        const exec = t.remote.exec.bind(t.remote)
        t.remote.exec = async (command, onData) => exec(command.replace('head -c 8000', 'head -c 100'), onData)
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(job.state, 'failed')
        assert.match(job.error!, /sent 100 of 8000 bytes/)
        assert.equal(fs.existsSync(target), false)
    })

    it('asks about an existing file: skip, overwrite, rename', async () => {
        const t = setup(['skip', 'overwrite', 'rename'])
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        fs.writeFileSync(target, 'old')
        const skipped = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(skipped.state, 'skipped')
        assert.equal(fs.readFileSync(target, 'utf8'), 'old')
        fs.writeFileSync(path.join(t.directory, 'a (1).bin'), 'taken')

        const overwritten = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(overwritten.state, 'done', overwritten.error)
        assert.deepEqual(fs.readFileSync(target), content)

        const renamed = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(renamed.state, 'done', renamed.error)
        assert.deepEqual(fs.readFileSync(path.join(t.directory, 'a (2).bin')), content)
        assert.equal(fs.readFileSync(path.join(t.directory, 'a (1).bin'), 'utf8'), 'taken')
        assert.deepEqual(t.asked.map(x => x.targetSize), [3, 3, content.length])
    })

    it('a dismissed conflict dialog cancels the job and touches nothing', async () => {
        const t = setup([])
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        fs.writeFileSync(target, 'old')
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(job.state, 'cancelled')
        assert.equal(fs.readFileSync(target, 'utf8'), 'old')
        assert.equal(fs.existsSync(target + PART_SUFFIX), false)
    })

    it('a preset action answers the conflict without asking', async () => {
        const t = setup([])
        t.remote.files.set('/r/a.bin', content)
        const target = path.join(t.directory, 'a.bin')
        fs.writeFileSync(target, 'old')
        const job = await t.run({ direction: 'download', source: '/r/a.bin', target, presetAction: 'overwrite' })
        assert.equal(job.state, 'done', job.error)
        assert.equal(t.asked.length, 0)
    })

    it('reports a missing source readably', async () => {
        const t = setup()
        const job = await t.run({ direction: 'download', source: '/r/none', target: path.join(t.directory, 'x') })
        assert.equal(job.state, 'failed')
        assert.match(job.error!, /NoSuchFile/)
    })

    it('checksum mode "always" verifies fresh transfers too, "never" none', async () => {
        const always = setup([], 'always')
        always.remote.files.set('/r/a.bin', content)
        const a = await always.run({ direction: 'download', source: '/r/a.bin', target: path.join(always.directory, 'a') })
        assert.equal(a.note, 'SHA-256 verified')

        const never = setup(['resume'], 'never')
        never.remote.files.set('/r/a.bin', content)
        const target = path.join(never.directory, 'a')
        fs.writeFileSync(target + PART_SUFFIX, content.subarray(0, 5000))
        const b = await never.run({ direction: 'download', source: '/r/a.bin', target })
        assert.equal(b.note, 'Resumed at 50% (4.9 KB), Size verified')
        assert.equal(never.remote.execLog.some(x => x.startsWith('sha256sum')), false)
    })
})

describe('TransferEngine uploads', () => {
    function localFile (directory: string, data = content): string {
        const p = path.join(directory, 'local.bin')
        fs.writeFileSync(p, data)
        return p
    }

    it('uploads to .part, verifies the size, renames and applies the local mode', async () => {
        const t = setup()
        const source = localFile(t.directory)
        fs.chmodSync(source, 0o640)
        const job = await t.run({ direction: 'upload', source, target: '/r/up.bin' })
        assert.equal(job.state, 'done', job.error)
        assert.deepEqual(t.remote.files.get('/r/up.bin'), content)
        assert.equal(t.remote.files.has('/r/up.bin' + PART_SUFFIX), false)
        if (process.platform !== 'win32') {
            assert.equal(t.remote.modes.get('/r/up.bin'), 0o640)
        }
        assert.equal(job.note, 'Size verified')
    })

    it('resumes an interrupted upload by appending to the .part', async () => {
        const t = setup(['resume'])
        const big = crypto.randomBytes(600_000)
        const source = localFile(t.directory, big)
        t.remote.failAfter = 300_000
        const job = await t.run({ direction: 'upload', source, target: '/r/up.bin' })
        assert.equal(job.state, 'failed')
        const partial = t.remote.files.get('/r/up.bin' + PART_SUFFIX)!.length
        assert.ok(partial > 0 && partial < big.length)

        t.queue.retry(job.id)
        await t.queue.whenIdle()
        assert.equal(job.state, 'done', job.error)
        assert.equal(sha(t.remote.files.get('/r/up.bin')!), sha(big))
        assert.match(job.note!, /^Resumed at \d+% \(.*\), SHA-256 verified$/)
        assert.equal(t.asked[0].partSize, partial)
    })

    it('starts over when the server ignores SSH_FXF_APPEND', async () => {
        const t = setup(['resume'])
        t.remote.honoursAppend = false
        const source = localFile(t.directory)
        t.remote.files.set('/r/up.bin' + PART_SUFFIX, content.subarray(0, 3000))
        const job = await t.run({ direction: 'upload', source, target: '/r/up.bin' })
        assert.equal(job.state, 'done', job.error)
        assert.deepEqual(t.remote.files.get('/r/up.bin'), content)
        assert.match(job.note!, /does not append to files: started over/)
    })

    it('detects a resumed upload whose partial file does not belong to this source', async () => {
        const t = setup(['resume'])
        const source = localFile(t.directory)
        t.remote.files.set('/r/up.bin' + PART_SUFFIX, Buffer.alloc(3000, 7))
        const job = await t.run({ direction: 'upload', source, target: '/r/up.bin' })
        assert.equal(job.state, 'failed')
        assert.match(job.error!, /Checksum mismatch/)
        assert.equal(t.remote.files.has('/r/up.bin' + PART_SUFFIX), false)
        assert.equal(t.remote.files.has('/r/up.bin'), false)
    })

    it('overwrite replaces the remote file safely and keeps its permissions', async () => {
        const t = setup(['overwrite'])
        const source = localFile(t.directory)
        t.remote.files.set('/r/up.bin', Buffer.from('old'))
        t.remote.modes.set('/r/up.bin', 0o100755)
        const job = await t.run({ direction: 'upload', source, target: '/r/up.bin' })
        assert.equal(job.state, 'done', job.error)
        assert.deepEqual(t.remote.files.get('/r/up.bin'), content)
        assert.equal(t.remote.modes.get('/r/up.bin'), 0o755)
        assert.deepEqual([...t.remote.files.keys()], ['/r/up.bin'], 'no backup or partial file is left behind')
    })

    it('rename uploads next to the existing file; restoreMode wins over everything', async () => {
        const t = setup(['rename'])
        const source = localFile(t.directory)
        t.remote.files.set('/r/up.bin', Buffer.from('old'))
        t.remote.files.set('/r/up (1).bin.part', Buffer.from('someone else'))
        const job = await t.run({ direction: 'upload', source, target: '/r/up.bin', restoreMode: 0o100604 })
        assert.equal(job.state, 'done', job.error)
        assert.equal(t.remote.files.get('/r/up.bin')!.toString(), 'old')
        assert.deepEqual(t.remote.files.get('/r/up (2).bin'), content)
        assert.equal(t.remote.modes.get('/r/up (2).bin'), 0o604)
    })

    it('cancelling mid-upload keeps the partial file for a later resume', async () => {
        const t = setup()
        const big = crypto.randomBytes(2_000_000)
        const source = localFile(t.directory, big)
        const [job] = t.queue.add([{ name: 'up.bin', size: 0, payload: { direction: 'upload', source, target: '/r/up.bin' } }])
        while (job.transferred < 500_000 && job.state === 'active') {
            await new Promise(resolve => setImmediate(resolve))
        }
        t.queue.cancel(job.id)
        await t.queue.whenIdle()
        assert.equal(job.state, 'cancelled')
        const partial = t.remote.files.get('/r/up.bin' + PART_SUFFIX)!
        assert.ok(partial.length >= 500_000 && partial.length < big.length)
        assert.deepEqual(partial, big.subarray(0, partial.length))
        assert.equal(t.remote.files.has('/r/up.bin'), false)
    })

    it('uploads an empty file', async () => {
        const t = setup()
        const source = localFile(t.directory, Buffer.alloc(0))
        const job = await t.run({ direction: 'upload', source, target: '/r/empty' })
        assert.equal(job.state, 'done', job.error)
        assert.equal(t.remote.files.get('/r/empty')!.length, 0)
    })
})
