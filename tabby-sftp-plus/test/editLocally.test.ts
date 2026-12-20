import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { LocalEditSessions, mayRunWhenOpened, sweepStaleEditFolders } from '../src/editLocally.ts'
import { FileEntry } from '../src/listing.ts'
import { isUnsafeName, sanitizeName } from '../src/paths.ts'
import { NewJob, TransferJob } from '../src/queue/transferQueue.ts'
import { FileJob } from '../src/transfer/engine.ts'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-sftp-plus-test-'))
after(() => fs.rmSync(work, { recursive: true, force: true }))

function entry (name: string, mode = 0o100644): FileEntry {
    return { name, path: `/srv/${name}`, isDirectory: false, isSymlink: false, size: 3, modified: 1000, mode }
}

async function until (condition: () => boolean): Promise<void> {
    for (let i = 0; i < 4000 && !condition(); i++) {
        await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.ok(condition(), 'timed out')
}

describe('unsafe names', () => {
    it('tells names that would leave their folder', () => {
        for (const name of ['', '.', '..', '../x', 'a/b', '/etc/passwd', 'a\\b', '..\\x', 'a\0b']) {
            assert.equal(isUnsafeName(name), true, JSON.stringify(name))
        }
        for (const name of ['a', '.bashrc', '...', 'a..b', 'report (1).txt', 'a:b', '~']) {
            assert.equal(isUnsafeName(name), false, name)
        }
    })

    it('a Windows name loses both kinds of separator', () => {
        assert.equal(sanitizeName('win32', '../../evil.bat'), '.._.._evil.bat')
        assert.equal(sanitizeName('win32', '..\\..\\evil.bat'), '.._.._evil.bat')
        assert.equal(sanitizeName('win32', 'a/b'), 'a_b')
        assert.equal(isUnsafeName(sanitizeName('win32', '..')), false)
        assert.equal(sanitizeName('win32', '..'), '_')
    })
})

describe('mayRunWhenOpened', () => {
    it('knows what the default handler runs rather than shows', () => {
        for (const name of ['setup.exe', 'run.BAT', 'x.cmd', 'a.js', 'a.vbs', 'a.hta', 'a.ps1', 'a.py', 'deploy.sh', 'go.command', 'x.terminal', 'a.desktop', 'a.jar', 'a.reg', 'a.lnk', 'a.scr', 'a.msi', 'notes.txt.exe', 'x.exe.', 'x.exe ']) {
            assert.equal(mayRunWhenOpened(name, 0o100644), true, name)
        }
        for (const name of ['notes.txt', 'nginx.conf', 'a.json', 'a.exe.txt', 'README', '.bashrc', 'Makefile', 'a.shx']) {
            assert.equal(mayRunWhenOpened(name, 0o100644), false, name)
        }
    })

    it('a file without an extension is told by its execute bit', () => {
        assert.equal(mayRunWhenOpened('backup', 0o100755), true)
        assert.equal(mayRunWhenOpened('backup', 0o100610), true)
        assert.equal(mayRunWhenOpened('.profile', 0o100700), true)
        assert.equal(mayRunWhenOpened('backup', 0o100644), false)
        assert.equal(mayRunWhenOpened('notes.txt', 0o100755), false, 'an editor opens this whatever its bits')
    })
})

describe('LocalEditSessions', () => {
    function harness (confirm: boolean) {
        const opened: string[] = []
        const asked: string[] = []
        const jobs: NewJob<FileJob>[] = []
        const sessions = new LocalEditSessions({
            enqueue: job => {
                jobs.push(job)
                return { state: 'queued' } as TransferJob<FileJob>
            },
            open: p => opened.push(p),
            confirmOpen: async name => {
                asked.push(name)
                return confirm
            },
            localFlavor: 'posix',
        })
        /** Plays the transfer queue: the file arrives as the server sent it, execute bits and all */
        const arrive = (job: NewJob<FileJob>): void => {
            fs.writeFileSync(job.payload.target, 'abc', { mode: 0o755 })
            fs.chmodSync(job.payload.target, 0o755)
            job.payload.onDone!(job.payload.target)
        }
        return { sessions, opened, asked, jobs, arrive }
    }

    it('refuses a name that would leave the temp folder', async () => {
        const h = harness(true)
        for (const name of ['..', '../../.zshrc', 'a/b', 'a\\b', '']) {
            await assert.rejects(h.sessions.start(entry(name)), /Unsafe name/)
        }
        assert.equal(h.jobs.length, 0)
        assert.equal(h.sessions.count, 0)
    })

    it('downloads a private copy and opens it only after it has been made private', async () => {
        const h = harness(true)
        await h.sessions.start(entry('nginx.conf', 0o100755))
        const [job] = h.jobs
        assert.equal(job.payload.privateCopy, true)
        assert.equal(path.basename(job.payload.target), 'nginx.conf')
        const realOpen = h.opened.push.bind(h.opened)
        let modeWhenOpened = -1
        h.opened.push = (...items: string[]) => {
            modeWhenOpened = fs.statSync(items[0]).mode & 0o777
            return realOpen(...items)
        }
        h.arrive(job)
        await until(() => h.opened.length === 1)
        assert.deepEqual(h.asked, [])
        if (process.platform !== 'win32') {
            assert.equal(modeWhenOpened, 0o600)
        }
        await h.sessions.dispose()
        assert.equal(fs.existsSync(path.dirname(job.payload.target)), false)
    })

    it('asks before opening what the system may run, and does not open it on "Cancel"', async () => {
        const declined = harness(false)
        await declined.sessions.start(entry('update.command'))
        declined.arrive(declined.jobs[0])
        // The copy nobody will edit is removed
        await until(() => declined.sessions.count === 0 && !fs.existsSync(path.dirname(declined.jobs[0].payload.target)))
        assert.deepEqual(declined.asked, ['update.command'])
        assert.deepEqual(declined.opened, [])

        const accepted = harness(true)
        await accepted.sessions.start(entry('backup', 0o100755))
        accepted.arrive(accepted.jobs[0])
        await until(() => accepted.opened.length === 1)
        assert.deepEqual(accepted.asked, ['backup'])
        // Asking for the same file again shows the copy being edited, after the same question
        await accepted.sessions.start(entry('backup', 0o100755))
        assert.equal(accepted.jobs.length, 1)
        assert.equal(accepted.asked.length, 2)
        assert.equal(accepted.opened.length, 2)
        await accepted.sessions.dispose()
    })
})

describe('sweepStaleEditFolders', () => {
    const day = 24 * 60 * 60 * 1000

    function folder (root: string, name: string, ageMs: number, owner?: number): string {
        const p = path.join(root, name)
        fs.mkdirSync(p)
        fs.writeFileSync(path.join(p, 'secret.conf'), 'x')
        if (owner !== undefined) {
            fs.writeFileSync(path.join(p, '.tabby-sftp-plus-owner'), String(owner))
        }
        const time = new Date(Date.now() - ageMs)
        for (const child of fs.readdirSync(p)) {
            fs.utimesSync(path.join(p, child), time, time)
        }
        fs.utimesSync(p, time, time)
        return p
    }

    it('removes only old folders of its own naming that no running window uses', async () => {
        const root = fs.mkdtempSync(path.join(work, 'tmp-'))
        const stale = folder(root, 'tabby-sftp-plus-Ab12Cd', 2 * day)
        const staleDeadOwner = folder(root, 'tabby-sftp-plus-dead00', 2 * day, 2 ** 30)
        const recent = folder(root, 'tabby-sftp-plus-Zz99Yy', day / 2)
        const inUse = folder(root, 'tabby-sftp-plus-live00', 2 * day, process.pid)
        const otherName = folder(root, 'tabby-sftp-plus-test-Ab12Cd', 2 * day)
        const unrelated = folder(root, 'some-other-app-Ab12Cd', 2 * day)
        const savedRecently = folder(root, 'tabby-sftp-plus-Ed1t3d', 2 * day)
        fs.utimesSync(path.join(savedRecently, 'secret.conf'), new Date(), new Date())
        const outside = folder(root, 'outside', 2 * day)
        const link = path.join(root, 'tabby-sftp-plus-L1nk00')
        if (process.platform !== 'win32') {
            fs.symlinkSync(outside, link)
        }
        fs.writeFileSync(path.join(root, 'tabby-sftp-plus-F1le00'), 'a file, not a folder')

        assert.equal(await sweepStaleEditFolders(root), 2)
        assert.equal(fs.existsSync(stale), false)
        assert.equal(fs.existsSync(staleDeadOwner), false)
        for (const kept of [recent, inUse, otherName, unrelated, savedRecently, outside, path.join(outside, 'secret.conf'), path.join(root, 'tabby-sftp-plus-F1le00')]) {
            assert.equal(fs.existsSync(kept), true, kept)
        }
        assert.equal(await sweepStaleEditFolders(path.join(root, 'missing')), 0)
    })
})
