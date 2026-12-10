import { FileEntry } from '../listing'
import { PathFlavor } from '../paths'

/** What walking a directory tree needs */
export interface TreeFs {
    list: (directory: string) => Promise<FileEntry[]>
    /** Removes a file or a symlink (never what the link points at) */
    removeFile: (path: string) => Promise<void>
    /** Removes an empty directory */
    removeDirectory: (path: string) => Promise<void>
    chmod: (path: string, mode: number) => Promise<void>
}

/** What a file pane needs from a file system, local or remote */
export interface PaneFs extends TreeFs {
    readonly kind: 'local'|'remote'
    readonly flavor: PathFlavor
    /** Whether POSIX permission bits mean something here */
    readonly hasModes: boolean
    home: () => Promise<string>
    exists: (path: string) => Promise<boolean>
    mkdir: (path: string) => Promise<void>
    rename: (from: string, to: string) => Promise<void>
}

export interface WalkOptions {
    onProgress?: (path: string) => void
    isCancelled?: () => boolean
}

function isRealDirectory (entry: FileEntry): boolean {
    // A link to a directory is handled as the link it is: never descended into
    return entry.isDirectory && !entry.isSymlink
}

/**
 * Deletes entries with everything below them. Every removal is awaited before its parent
 * directory is removed: an rmdir racing its children's unlinks fails with "not empty".
 * Returns how many items were removed; stops quietly when cancelled.
 */
export async function removeRecursive (fs: TreeFs, entries: FileEntry[], options: WalkOptions = {}): Promise<number> {
    let removed = 0
    for (const entry of entries) {
        if (options.isCancelled?.()) {
            break
        }
        options.onProgress?.(entry.path)
        if (isRealDirectory(entry)) {
            removed += await removeRecursive(fs, await fs.list(entry.path), options)
            if (options.isCancelled?.()) {
                break
            }
            await fs.removeDirectory(entry.path)
        } else {
            await fs.removeFile(entry.path)
        }
        removed++
    }
    return removed
}

/** For `chmod -R`: a directory needs search permission wherever it is readable (like chmod's "X") */
export function directoryMode (mode: number): number {
    return mode | (mode & 0o444) >> 2
}

/**
 * Sets permissions on entries and, when `recursive`, on everything below them.
 * Children are changed before their directory so that taking away our own access
 * to a directory cannot stop the walk half-way.
 */
export async function chmodEntries (fs: TreeFs, entries: FileEntry[], mode: number, recursive: boolean, options: WalkOptions = {}): Promise<number> {
    let changed = 0
    for (const entry of entries) {
        if (options.isCancelled?.()) {
            break
        }
        if (entry.isSymlink && recursive) {
            // chmod follows links: a link inside the tree could point anywhere
            continue
        }
        options.onProgress?.(entry.path)
        if (recursive && isRealDirectory(entry)) {
            changed += await chmodEntries(fs, await fs.list(entry.path), mode, true, options)
            await fs.chmod(entry.path, directoryMode(mode))
        } else {
            await fs.chmod(entry.path, mode)
        }
        changed++
    }
    return changed
}

/** Runs `worker` over `items` with at most `limit` running at once, keeping the order of results */
export async function mapLimit<T, R> (items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length)
    let next = 0
    const run = async (): Promise<void> => {
        while (next < items.length) {
            const index = next++
            results[index] = await worker(items[index])
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
    return results
}
