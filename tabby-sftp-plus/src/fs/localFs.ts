import { promises as fs, Dirent } from 'fs'
import * as os from 'os'
import * as nodePath from 'path'
import { FileEntry } from '../listing'
import { DRIVES_ROOT, PathFlavor } from '../paths'
import { PaneFs, mapLimit } from './paneFs'

const STAT_CONCURRENCY = 32
const DRIVE_PROBE_TIMEOUT = 2000

/** The local disk through Node's fs (available in Tabby's renderer) */
export class LocalFs implements PaneFs {
    readonly kind = 'local'
    readonly flavor: PathFlavor = process.platform === 'win32' ? 'win32' : 'posix'
    readonly hasModes = process.platform !== 'win32'

    async home (): Promise<string> {
        // HOME may be unset on Windows; os.homedir() falls back to USERPROFILE
        return os.homedir()
    }

    async list (directory: string): Promise<FileEntry[]> {
        if (this.flavor === 'win32' && directory === DRIVES_ROOT) {
            return this.listDrives()
        }
        const names = await fs.readdir(directory, { withFileTypes: true })
        return mapLimit(names, STAT_CONCURRENCY, dirent => this.describe(directory, dirent))
    }

    /** One entry by path, e.g. for a file dropped from the OS file manager */
    async entry (path: string): Promise<FileEntry> {
        const stat = await fs.stat(path)
        return {
            name: nodePath.basename(path),
            path,
            isDirectory: stat.isDirectory(),
            isSymlink: false,
            size: stat.size,
            modified: stat.mtimeMs,
            mode: this.hasModes ? stat.mode : 0,
        }
    }

    async exists (path: string): Promise<boolean> {
        try {
            await fs.lstat(path)
            return true
        } catch {
            return false
        }
    }

    async mkdir (path: string): Promise<void> {
        await fs.mkdir(path)
    }

    async rename (from: string, to: string): Promise<void> {
        // fs.rename silently replaces an existing file
        if (await this.exists(to) && nodePath.resolve(from).toLowerCase() !== nodePath.resolve(to).toLowerCase()) {
            throw Object.assign(new Error('A file or folder with this name already exists'), { code: 'EEXIST' })
        }
        await fs.rename(from, to)
    }

    async removeFile (path: string): Promise<void> {
        try {
            await fs.unlink(path)
        } catch (error) {
            // Windows directory links and junctions are removed like directories
            if (process.platform === 'win32' && ['EPERM', 'EISDIR'].includes((error as { code?: string }).code ?? '')) {
                await fs.rmdir(path)
                return
            }
            throw error
        }
    }

    async removeDirectory (path: string): Promise<void> {
        await fs.rmdir(path)
    }

    async chmod (path: string, mode: number): Promise<void> {
        await fs.chmod(path, mode)
    }

    private async describe (directory: string, dirent: Dirent): Promise<FileEntry> {
        const path = nodePath.join(directory, dirent.name)
        const entry: FileEntry = {
            name: dirent.name,
            path,
            isDirectory: dirent.isDirectory(),
            isSymlink: dirent.isSymbolicLink(),
            size: 0,
            modified: 0,
            mode: 0,
        }
        try {
            // Locked system files (pagefile.sys...) cannot be stat'ed: they are still listed
            const stat = await fs.lstat(path)
            entry.size = stat.size
            entry.modified = stat.mtimeMs
            entry.mode = this.hasModes ? stat.mode : 0
        } catch {
            return entry
        }
        if (entry.isSymlink) {
            entry.linkTarget = await fs.readlink(path).catch(() => undefined)
            try {
                const target = await fs.stat(path)
                entry.isDirectory = target.isDirectory()
                entry.size = target.size
            } catch {
                entry.broken = true
            }
        }
        return entry
    }

    private async listDrives (): Promise<FileEntry[]> {
        const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i))
        const found = await Promise.all(letters.map(async letter => {
            const root = `${letter}:\\`
            // A disconnected network drive can take very long to answer
            const timeout = new Promise<boolean>(resolve => setTimeout(() => resolve(false), DRIVE_PROBE_TIMEOUT))
            const ok = await Promise.race([fs.access(root).then(() => true, () => false), timeout])
            return ok ? root : null
        }))
        return found.filter((x): x is string => x !== null).map(root => ({
            name: root.substring(0, 2),
            path: root,
            isDirectory: true,
            isSymlink: false,
            isDrive: true,
            size: 0,
            modified: 0,
            mode: 0,
        }))
    }
}
