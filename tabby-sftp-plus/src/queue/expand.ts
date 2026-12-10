import { FileEntry } from '../listing'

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
}

/**
 * Turns a selection of files and folders into a flat plan: which directories to create and
 * which files to copy where. Folders are walked breadth-first using `source.list`.
 *
 * Symlinks to files are copied as files. Symlinks to directories are not followed: a link
 * pointing at an ancestor would otherwise never end.
 */
export async function expandItems (
    items: FileEntry[],
    targetDirectory: string,
    source: ExpandSource,
    options: ExpandOptions,
): Promise<TransferPlan> {
    const plan: TransferPlan = { directories: [], files: [], skipped: [], totalBytes: 0 }
    const targetName = options.targetName ?? (name => name)
    const pending: { entry: FileEntry, targetDirectory: string, prefix: string, top: boolean }[] =
        items.map(entry => ({ entry, targetDirectory, prefix: '', top: true }))

    for (let i = 0; i < pending.length; i++) {
        if (options.isCancelled?.()) {
            throw new Error('Cancelled')
        }
        const { entry, prefix, top } = pending[i]
        const name = targetName(entry.name)
        const target = options.joinTarget(pending[i].targetDirectory, name)
        const displayName = prefix + name

        if (entry.broken) {
            plan.skipped.push({ path: entry.path, reason: 'Broken link' })
            continue
        }
        if (!entry.isDirectory) {
            plan.files.push({ source: entry.path, target, name: displayName, size: entry.size, mode: entry.mode, modified: entry.modified })
            plan.totalBytes += entry.size
            continue
        }
        if (entry.isSymlink && !top) {
            plan.skipped.push({ path: entry.path, reason: 'Link to a folder (not followed)' })
            continue
        }

        plan.directories.push(target)
        let children: FileEntry[]
        try {
            children = await source.list(entry.path)
        } catch (error) {
            plan.skipped.push({ path: entry.path, reason: error instanceof Error ? error.message : String(error) })
            continue
        }
        for (const child of children) {
            pending.push({ entry: child, targetDirectory: target, prefix: `${displayName}/`, top: false })
        }
        options.onProgress?.(plan.files.length)
    }
    return plan
}
