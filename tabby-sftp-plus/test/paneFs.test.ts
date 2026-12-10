import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chmodEntries, directoryMode, mapLimit, removeRecursive } from '../src/fs/paneFs.ts'
import { FileEntry } from '../src/listing.ts'

function entry (path: string, extra: Partial<FileEntry> = {}): FileEntry {
    return { name: path.split('/').pop()!, path, isDirectory: false, isSymlink: false, size: 1, modified: 0, mode: 0o644, ...extra }
}

const dir = (path: string, extra: Partial<FileEntry> = {}) => entry(path, { isDirectory: true, ...extra })

/** A tree whose operations take a while, so that a missing await shows up as a wrong order */
function slowTree () {
    const tree: Record<string, FileEntry[]> = {
        '/d': [entry('/d/a'), dir('/d/sub'), entry('/d/b'), dir('/d/link', { isSymlink: true })],
        '/d/sub': [entry('/d/sub/c'), dir('/d/sub/deep')],
        '/d/sub/deep': [entry('/d/sub/deep/e')],
        '/d/link': [entry('/elsewhere/outside')],
    }
    const present = new Set(['/d', '/top', ...Object.values(tree).flat().map(x => x.path)])
    const log: string[] = []
    const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    const fs = {
        list: async (path: string) => tree[path],
        removeFile: async (path: string) => {
            await pause(5)
            present.delete(path)
            log.push(`unlink ${path}`)
        },
        removeDirectory: async (path: string) => {
            if ([...present].some(x => x.startsWith(`${path}/`))) {
                throw new Error(`Failure: ${path} is not empty`)
            }
            await pause(1)
            present.delete(path)
            log.push(`rmdir ${path}`)
        },
        chmod: async (path: string, mode: number) => {
            await pause(1)
            log.push(`chmod ${mode.toString(8)} ${path}`)
        },
    }
    return { fs, log, present }
}

describe('removeRecursive', () => {
    it('removes every child before its directory, awaiting each step', async () => {
        const t = slowTree()
        const removed = await removeRecursive(t.fs, [dir('/d'), entry('/top')])
        assert.deepEqual(t.log, [
            'unlink /d/a',
            'unlink /d/sub/c',
            'unlink /d/sub/deep/e',
            'rmdir /d/sub/deep',
            'rmdir /d/sub',
            'unlink /d/b',
            'unlink /d/link',
            'rmdir /d',
            'unlink /top',
        ])
        assert.equal(removed, 9)
        assert.deepEqual([...t.present], ['/elsewhere/outside'], 'a linked folder is unlinked, never emptied')
    })

    it('stops when cancelled and leaves the rest in place', async () => {
        const t = slowTree()
        let steps = 0
        await removeRecursive(t.fs, [dir('/d')], { isCancelled: () => ++steps > 3 })
        assert.ok(t.present.has('/d'))
        assert.ok(t.log.length > 0 && t.log.length < 8)
        assert.equal(t.log.some(x => x === 'rmdir /d'), false)
    })

    it('reports progress and propagates the first error', async () => {
        const t = slowTree()
        const seen: string[] = []
        t.fs.removeFile = async path => {
            if (path === '/d/sub/c') {
                throw new Error('Permission denied')
            }
        }
        await assert.rejects(removeRecursive(t.fs, [dir('/d')], { onProgress: path => seen.push(path) }), /Permission denied/)
        assert.deepEqual(seen, ['/d', '/d/a', '/d/sub', '/d/sub/c'])
    })
})

describe('chmodEntries', () => {
    it('changes just the selected entries when not recursive', async () => {
        const t = slowTree()
        assert.equal(await chmodEntries(t.fs, [dir('/d'), entry('/top')], 0o640, false), 2)
        assert.deepEqual(t.log, ['chmod 640 /d', 'chmod 640 /top'])
    })

    it('recursive: children first, folders get search permission, links are skipped', async () => {
        const t = slowTree()
        await chmodEntries(t.fs, [dir('/d')], 0o640, true)
        assert.deepEqual(t.log, [
            'chmod 640 /d/a',
            'chmod 640 /d/sub/c',
            'chmod 640 /d/sub/deep/e',
            'chmod 750 /d/sub/deep',
            'chmod 750 /d/sub',
            'chmod 640 /d/b',
            'chmod 750 /d',
        ])
    })

    it('derives a directory mode like chmod X', () => {
        assert.equal(directoryMode(0o644), 0o755)
        assert.equal(directoryMode(0o600), 0o700)
        assert.equal(directoryMode(0o000), 0o000)
        assert.equal(directoryMode(0o2640), 0o2750)
    })
})

describe('mapLimit', () => {
    it('keeps the order and never runs more than the limit at once', async () => {
        let running = 0
        let peak = 0
        const result = await mapLimit([5, 1, 4, 2, 3, 0], 2, async n => {
            peak = Math.max(peak, ++running)
            await new Promise(resolve => setTimeout(resolve, n))
            running--
            return n * 2
        })
        assert.deepEqual(result, [10, 2, 8, 4, 6, 0])
        assert.equal(peak, 2)
        assert.deepEqual(await mapLimit([], 4, async () => 1), [])
    })
})
