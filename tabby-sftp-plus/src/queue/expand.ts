import { FileEntry } from '../listing'
import { isUnsafeName } from '../paths'
import { numberedName } from './conflict'

/** A scan stops with an error beyond these: a server can describe a tree without end */
export const MAX_SCAN_ENTRIES = 200000
export const MAX_SCAN_DEPTH = 64

export interface ExpandSource {
    list: (directory: string) => Promise<FileEntry[]>
}

export interface PlannedFile {
    source: string
    target: string
    /** Path relative to the destination directory, for display */
    name: string
    size: number
    mode: number
    modified: number
}

export interface TransferPlan {
    /** Directories to create at the destination, parents before children */
    directories: string[]
    files: PlannedFile[]
    /** Things left out, with the reason */
    skipped: { path: string, reason: string }[]
    totalBytes: number
}

export interface ExpandOptions {
    /** Joins a destination directory and a name, in the destination's path style */
    joinTarget: (directory: string, name: string) => string
    /** Adapts a source name to what the destination allows (e.g. ":" on Windows) */
    targetName?: (name: string) => string
    /** Checked between directory listings */
    isCancelled?: () => boolean
    onProgress?: (filesFound: number) => void
    /** The destination does not tell "File" from "file" (Windows, macOS) */
    foldCase?: boolean
    maxEntries?: number
    maxDepth?: number
}

/**
 * Turns a selection of files and folders into a flat plan: which directories to create and
 * which files to copy where. Folders are walked breadth-first using `source.list`.
 *
 * Symlinks to files are copied as files. Symlinks to directories are not followed: a link
 * pointing at an ancestor would otherwise never end.
 *
 * Names are not trusted: one that would leave its directory is left out ("Unsafe name"), and
 * a second file that lands on the same destination as an earlier one (":" and "_" on Windows,
 * "File" and "file" on a case-insensitive disk) is numbered instead of sharing its `.part`.
 * The scan is refused beyond `maxEntries` items or `maxDepth` levels.
 */
export async function expandItems (
    items: FileEntry[],
    targetDirectory: string,
    source: ExpandSource,
    options: ExpandOptions,
): Promise<TransferPlan> {
    const plan: TransferPlan = { directories: [], files: [], skipped: [], totalBytes: 0 }
    const targetName = options.targetName ?? (name => name)
    const maxEntries = options.maxEntries ?? MAX_SCAN_ENTRIES
    const maxDepth = options.maxDepth ?? MAX_SCAN_DEPTH
    const key = (path: string): string => options.foldCase ? path.normalize('NFC').toLowerCase() : path
    /** Destinations already planned */
    const taken = new Set<string>()
    const pending: { entry: FileEntry, targetDirectory: string, prefix: string, depth: number }[] =
        items.map(entry => ({ entry, targetDirectory, prefix: '', depth: 0 }))
    const tooMany = (): Error => new Error(`Too many items: more than ${maxEntries} files and folders. Transfer the folders one at a time`)
    if (pending.length > maxEntries) {
        throw tooMany()
    }

    // The list grows while it is walked: breadth-first without recursion
    for (const item of pending) {
        if (options.isCancelled?.()) {
            throw new Error('Cancelled')
        }
        const { entry, prefix, depth } = item
        if (isUnsafeName(entry.name)) {
            plan.skipped.push({ path: entry.path, reason: 'Unsafe name' })
            continue
        }
        let name = targetName(entry.name)
        if (isUnsafeName(name)) {
            plan.skipped.push({ path: entry.path, reason: 'Unsafe name' })
            continue
        }
        let target = options.joinTarget(item.targetDirectory, name)

        if (entry.broken) {
            plan.skipped.push({ path: entry.path, reason: 'Broken link' })
            continue
        }
        if (!entry.isDirectory) {
            for (let n = 1; taken.has(key(target)); n++) {
                name = numberedName(targetName(entry.name), n)
                target = options.joinTarget(item.targetDirectory, name)
            }
            taken.add(key(target))
            plan.files.push({ source: entry.path, target, name: prefix + name, size: entry.size, mode: entry.mode, modified: entry.modified })
            plan.totalBytes += entry.size
            continue
        }
        if (entry.isSymlink && depth > 0) {
            plan.skipped.push({ path: entry.path, reason: 'Link to a folder (not followed)' })
            continue
        }
        if (depth >= maxDepth) {
            throw new Error(`Folders are nested more than ${maxDepth} levels deep: ${entry.path}`)
        }

        const displayName = prefix + name
        taken.add(key(target))
        plan.directories.push(target)
        const children = await source.list(entry.path).catch(error => {
            plan.skipped.push({ path: entry.path, reason: error instanceof Error ? error.message : String(error) })
            return []
        })
        if (pending.length + children.length > maxEntries) {
            throw tooMany()
        }
        for (const child of children) {
            pending.push({ entry: child, targetDirectory: target, prefix: `${displayName}/`, depth: depth + 1 })
        }
        options.onProgress?.(plan.files.length)
    }
    return plan
}
