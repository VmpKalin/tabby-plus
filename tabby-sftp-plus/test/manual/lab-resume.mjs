// End-to-end check of the transfer engine against the SSH lab (test-env/README.md).
// Not part of `yarn test:unit`: it needs the lab running and russh, which is built for Electron's ABI.
//
//   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron tabby-sftp-plus/test/manual/lab-resume.mjs
//
// It drives the real queue and engine sources; only the thin adapter from russh to the engine's
// RemoteApi is local to this file (in the app that is src/fs/remoteFs.ts on top of tabby-ssh).
import { createRequire } from 'node:module'
import * as nodeModule from 'node:module'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const hooks = await import(pathToFileURL(path.join(root, 'scripts/test-hooks.mjs')).href)
nodeModule.registerHooks(hooks)
const src = name => import(pathToFileURL(path.join(root, 'tabby-sftp-plus/src', name)).href)

const { TransferQueue } = await src('queue/transferQueue.ts')
const { ConflictPolicy } = await src('queue/conflict.ts')
const { expandItems } = await src('queue/expand.ts')
const { TransferEngine, PART_SUFFIX } = await src('transfer/engine.ts')
const { drainExecChannel } = await src('transfer/exec.ts')
const { CAPABILITY_PROBE, parseCapabilities } = await src('transfer/commands.ts')
const { describeError } = await src('errors.ts')
const russh = createRequire(import.meta.url)(path.join(root, 'app/node_modules/russh'))

const HOST = process.env.LAB_HOST ?? '127.0.0.1:2202'
const USER = process.env.LAB_USER ?? 'test'
const PASSWORD = process.env.LAB_PASSWORD ?? 'test-pass'
const MB = 1024 * 1024
// russh's SftpFileType is a const enum: it has no runtime value
const FILE_TYPE_DIRECTORY = 0
const FILE_TYPE_SYMLINK = 2

class Lab {
    static async connect (capabilities) {
        const lab = new Lab()
        const transport = await russh.SshTransport.newSocket(HOST)
        // The lab's host keys are throw-away; a real client must verify them
        const client = await russh.SSHClient.connect(transport, async () => true, {})
        lab.client = await client.authenticateWithPassword(USER, PASSWORD)
        if (!(lab.client instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Authentication failed')
        }
        lab.sftp = await lab.client.activateSFTP(await lab.client.openSessionChannel())
        lab.forcedCapabilities = capabilities
        return lab
    }

    async open (p, flags) {
        const inner = await this.sftp.open(p, flags)
        return {
            read: () => inner.read(256 * 1024),
            write: chunk => inner.writeAll(chunk),
            close: () => inner.shutdown(),
        }
    }

    async stat (p) {
        // russh's SFTP.stat() wrapper drops permissions and mtime; the native object has them
        const s = await this.sftp.inner.stat(p)
        return { size: parseInt(s.size), mode: s.permissions ?? 0, isDirectory: s.type() === FILE_TYPE_DIRECTORY, modified: (s.mtime ?? 0) * 1000 }
    }

    async list (directory) {
        return (await this.sftp.readDirectory(directory)).map(e => ({
            name: e.name,
            path: path.posix.join(directory, e.name),
            isDirectory: e.metadata.type === FILE_TYPE_DIRECTORY,
            isSymlink: e.metadata.type === FILE_TYPE_SYMLINK,
            size: e.metadata.size,
            mode: e.metadata.permissions ?? 0,
            modified: (e.metadata.mtime ?? 0) * 1000,
        }))
    }

    rename (a, b) { return this.sftp.rename(a, b) }
    unlink (p) { return this.sftp.removeFile(p) }
    chmod (p, mode) { return this.sftp.chmod(p, mode) }

    async exec (command, onData, signal) {
        const channel = await this.client.activateChannel(await this.client.openSessionChannel())
        await channel.requestExec(command)
        await drainExecChannel(channel, onData, signal)
    }

    async execText (command) {
        const chunks = []
        await this.exec(command, chunk => chunks.push(Buffer.from(chunk)))
        return Buffer.concat(chunks).toString()
    }

    async capabilities () {
        return this.forcedCapabilities ?? parseCapabilities(await this.execText(CAPABILITY_PROBE))
    }

    disconnect () { return this.client.disconnect() }
}

function sha256 (file) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256')
        fs.createReadStream(file).on('data', d => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject)
    })
}

const results = []
function record (name, ok, detail) {
    results.push({ name, ok })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}

/** Queue wired to the engine the way the tab does it; `answers` replaces the conflict dialog */
function makeQueue (getLab, answers, checksum = 'resumed') {
    const asked = []
    const conflicts = new ConflictPolicy(async (info, actions) => {
        asked.push({ partSize: info.partSize, targetSize: info.targetSize, actions })
        return { action: answers.shift() ?? 'overwrite', applyToAll: false }
    })
    const engine = new TransferEngine({ remote: getLab, conflicts, checksum: () => checksum, localHasModes: process.platform !== 'win32' })
    const queue = new TransferQueue(engine.run, { concurrency: 2, describeError: e => `${describeError(e, 'write').message} [${describeError(e).detail}]` })
    return { queue, asked }
}

/** Calls `action` once the job has moved `bytes` */
function when (job, bytes, action) {
    const timer = setInterval(() => {
        if (job.transferred >= bytes || job.state !== 'active' && job.state !== 'queued') {
            clearInterval(timer)
            if (job.state === 'active') {
                action()
            }
        }
    }, 5)
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-sftp-plus-lab-'))
const remoteHome = '/home/' + USER
let lab = await Lab.connect()
try {
    const expected = (await lab.execText('cat files/large.bin.sha256')).trim().split(/\s+/)[0]
    const size = (await lab.stat(`${remoteHome}/files/large.bin`)).size
    console.log(`electron ${process.versions.electron}, node ${process.versions.node}; large.bin: ${size} bytes, sha256 ${expected}`)
    console.log('capabilities', await lab.capabilities())

    // --- 1. download, connection dropped mid-way, resumed on a new connection -----------------
    {
        const target = path.join(work, 'large.bin')
        const { queue, asked } = makeQueue(() => lab, ['resume'])
        const [job] = queue.add([{ name: 'large.bin', size, payload: { direction: 'download', source: `${remoteHome}/files/large.bin`, target } }])
        when(job, 100 * MB, () => lab.disconnect())
        let started = Date.now()
        await queue.whenIdle()
        const partSize = fs.existsSync(target + PART_SUFFIX) ? fs.statSync(target + PART_SUFFIX).size : -1
        record('download: dropped connection fails the job and keeps the .part', job.state === 'failed' && partSize > 0 && partSize < size && !fs.existsSync(target),
            `state=${job.state} error="${job.error}" part=${partSize} bytes after ${Date.now() - started} ms`)

        lab = await Lab.connect()
        started = Date.now()
        queue.retry(job.id)
        await queue.whenIdle()
        const digest = fs.existsSync(target) ? await sha256(target) : 'missing'
        record('download: resumed from the .part over exec-offset, sha256 matches large.bin.sha256',
            job.state === 'done' && digest === expected && !fs.existsSync(target + PART_SUFFIX) && asked[0]?.actions.includes('resume'),
            `state=${job.state} note="${job.note}" error="${job.error ?? ""}" resumedFrom=${partSize} sha256=${digest} in ${Date.now() - started} ms`)
    }

    // --- 2. download, cancelled mid-way, server without a shell: starts over ---------------------
    {
        const target = path.join(work, 'large-noshell.bin')
        const noShell = await Lab.connect({ offsetRead: false, sha256: false })
        const { queue } = makeQueue(() => noShell, ['resume'])
        const [job] = queue.add([{ name: 'large-noshell.bin', size, payload: { direction: 'download', source: `${remoteHome}/files/large.bin`, target } }])
        when(job, 60 * MB, () => queue.cancel(job.id))
        await queue.whenIdle()
        const partSize = fs.statSync(target + PART_SUFFIX).size
        record('download: cancel keeps the .part', job.state === 'cancelled' && partSize >= 60 * MB && partSize < size, `part=${partSize}`)
        queue.retry(job.id)
        await queue.whenIdle()
        const digest = await sha256(target)
        record('download: without tail/head the transfer restarts from zero and still matches', job.state === 'done' && digest === expected && /started over/.test(job.note ?? '') && job.attempts === 2,
            `note="${job.note}" sha256 ok=${digest === expected}`)
        await noShell.disconnect()
    }

    // --- 3. upload, cancelled mid-way, resumed with APPEND ------------------------------------------
    {
        const source = path.join(work, 'large.bin')
        const target = `${remoteHome}/upload/lab-resume-upload.bin`
        await lab.unlink(target).catch(() => null)
        await lab.unlink(target + PART_SUFFIX).catch(() => null)
        const { queue, asked } = makeQueue(() => lab, ['resume'])
        const [job] = queue.add([{ name: 'lab-resume-upload.bin', size, payload: { direction: 'upload', source, target } }])
        when(job, 100 * MB, () => queue.cancel(job.id))
        let started = Date.now()
        await queue.whenIdle()
        const partSize = (await lab.stat(target + PART_SUFFIX)).size
        record('upload: cancel keeps the remote .part', job.state === 'cancelled' && partSize > 0 && partSize < size, `part=${partSize} bytes after ${Date.now() - started} ms`)

        started = Date.now()
        queue.retry(job.id)
        await queue.whenIdle()
        const remoteDigest = (await lab.execText(`sha256sum ${target}`)).split(/\s+/)[0]
        const partGone = await lab.stat(target + PART_SUFFIX).then(() => false, () => true)
        record('upload: resumed with SSH_FXF_APPEND, remote sha256sum matches',
            job.state === 'done' && remoteDigest === expected && partGone && asked[0]?.actions[0] === 'resume',
            `state=${job.state} note="${job.note}" resumedFrom=${partSize} remote sha256=${remoteDigest} in ${Date.now() - started} ms`)

        // --- 4. upload interrupted by a dropped connection, resumed on a new one ---------------------
        const target2 = `${remoteHome}/upload/lab-resume-upload2.bin`
        const { queue: queue2 } = makeQueue(() => lab, ['resume'])
        const [job2] = queue2.add([{ name: 'lab-resume-upload2.bin', size, payload: { direction: 'upload', source, target: target2 } }])
        when(job2, 150 * MB, () => lab.disconnect())
        await queue2.whenIdle()
        const failedState = job2.state
        const failedError = job2.error
        lab = await Lab.connect()
        const part2 = (await lab.stat(target2 + PART_SUFFIX)).size
        queue2.retry(job2.id)
        await queue2.whenIdle()
        const digest2 = (await lab.execText(`sha256sum ${target2}`)).split(/\s+/)[0]
        record('upload: dropped connection, resumed on a new connection, remote sha256sum matches',
            failedState === 'failed' && job2.state === 'done' && digest2 === expected,
            `first error="${failedError}" resumedFrom=${part2} note="${job2.note}"`)

        // --- 5. overwrite keeps the old file's mode, rename picks a free name ------------------------
        await lab.chmod(target, 0o640)
        const small = path.join(work, 'small.txt')
        fs.writeFileSync(small, 'hello from the lab script\n')
        const { queue: queue3 } = makeQueue(() => lab, ['overwrite', 'rename'], 'always')
        const jobs = queue3.add([
            { name: 'a', size: 0, payload: { direction: 'upload', source: small, target } },
        ])
        await queue3.whenIdle()
        jobs.push(...queue3.add([{ name: 'b', size: 0, payload: { direction: 'upload', source: small, target } }]))
        await queue3.whenIdle()
        const after = await lab.stat(target)
        const renamed = await lab.stat(`${remoteHome}/upload/lab-resume-upload (1).bin`).catch(() => null)
        record('upload: overwrite replaces the file and keeps its mode; rename uses "name (1)"',
            jobs.every(j => j.state === 'done') && after.size === 26 && (after.mode & 0o777) === 0o640 && renamed?.size === 26,
            `mode=${(after.mode & 0o777).toString(8)} notes=${jobs.map(j => j.note).join(' | ')}`)
        for (const p of [target, target2, `${remoteHome}/upload/lab-resume-upload (1).bin`]) {
            await lab.unlink(p).catch(() => null)
        }
    }

    // --- 6. a folder with 4000 files through expandItems and the queue ------------------------------
    {
        const started = Date.now()
        const top = (await lab.list(`${remoteHome}/files`)).filter(e => e.name === 'many')
        const plan = await expandItems(top, work, { list: d => lab.list(d) }, { joinTarget: (d, n) => path.join(d, n) })
        const listed = Date.now() - started
        for (const directory of plan.directories) {
            fs.mkdirSync(directory, { recursive: true })
        }
        const { queue } = makeQueue(() => lab, [], 'never')
        queue.add(plan.files.map(f => ({ name: f.name, size: f.size, payload: { direction: 'download', source: f.source, target: f.target } })))
        await queue.whenIdle()
        const stats = queue.stats()
        const onDisk = fs.readdirSync(path.join(work, 'many')).length
        record('folder download: files/many', plan.files.length === 4000 && stats.counts.done === 4000 && onDisk === 4000,
            `${plan.files.length} planned (listing ${listed} ms), ${stats.counts.done} done, ${stats.counts.failed} failed, ${onDisk} on disk, ${Date.now() - started} ms total, concurrency 2`)
    }
} finally {
    await lab.disconnect().catch(() => null)
    fs.rmSync(work, { recursive: true, force: true })
}

const failed = results.filter(x => !x.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
