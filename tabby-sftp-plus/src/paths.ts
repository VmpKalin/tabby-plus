import { posix, win32 } from 'path'

export type PathFlavor = 'posix'|'win32'

/** Virtual directory above the Windows drive roots: lists the drives */
export const DRIVES_ROOT = ''

export interface Breadcrumb {
    name: string
    path: string
}

function api (flavor: PathFlavor) {
    return flavor === 'win32' ? win32 : posix
}

export function joinPath (flavor: PathFlavor, directory: string, name: string): string {
    if (flavor === 'win32' && directory === DRIVES_ROOT) {
        return name
    }
    return api(flavor).join(directory, name)
}

export function baseName (flavor: PathFlavor, path: string): string {
    return api(flavor).basename(path)
}

export function isRoot (flavor: PathFlavor, path: string): boolean {
    if (flavor === 'win32') {
        return path === DRIVES_ROOT
    }
    return path === '/'
}

/** Returns null when there is nothing above `path` */
export function parentPath (flavor: PathFlavor, path: string): string|null {
    if (isRoot(flavor, path)) {
        return null
    }
    const parent = api(flavor).dirname(path)
    if (parent === path) {
        // C:\ or \\server\share\ : the drive list is the level above
        return flavor === 'win32' ? DRIVES_ROOT : null
    }
    return parent
}

export function breadcrumbs (flavor: PathFlavor, path: string): Breadcrumb[] {
    const result: Breadcrumb[] = []
    let current: string|null = path
    while (current !== null && !isRoot(flavor, current)) {
        const parent = parentPath(flavor, current)
        const isDriveRoot = flavor === 'win32' && parent === DRIVES_ROOT
        result.unshift({
            // basename() of a drive root is empty
            name: isDriveRoot ? current.replace(/[\\/]+$/, '') : baseName(flavor, current),
            path: current,
        })
        current = parent
    }
    return result
}

/**
 * Turns what the user typed in the path box into an absolute path.
 * Relative input is resolved against `current`.
 */
export function normalizeInput (flavor: PathFlavor, input: string, current: string, home: string): string {
    let text = input.trim()
    if (!text) {
        return current
    }
    if (text === '~') {
        return home
    }
    if (text.startsWith('~/') || flavor === 'win32' && text.startsWith('~\\')) {
        text = joinPath(flavor, home, text.substring(2))
    }
    if (flavor === 'win32') {
        text = text.replace(/\//g, '\\')
        if (/^[a-zA-Z]:$/.test(text)) {
            // "C:" alone means "current directory on C" to win32.resolve
            text += '\\'
        }
        if (win32.isAbsolute(text)) {
            const normalized = win32.normalize(text)
            return /^[a-z]:/.test(normalized) ? normalized[0].toUpperCase() + normalized.substring(1) : normalized
        }
        return current === DRIVES_ROOT ? current : win32.resolve(current, text)
    }
    return posix.resolve(current, text)
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** Returns a reason when `name` cannot be used as a file name, null when it is fine */
export function invalidNameReason (flavor: PathFlavor, name: string): string|null {
    if (!name || name === '.' || name === '..') {
        return 'Enter a name'
    }
    if (name.includes('/') || name.includes('\0')) {
        return 'A name cannot contain "/"'
    }
    if (flavor === 'win32') {
        if (/[<>:"\\|?*\x00-\x1f]/.test(name)) {
            return 'A name cannot contain < > : " \\ | ? *'
        }
        if (/[. ]$/.test(name)) {
            return 'A name cannot end with a dot or a space'
        }
        if (WINDOWS_RESERVED.test(name)) {
            return 'This name is reserved by Windows'
        }
    }
    return null
}

/**
 * True for a name that must never be joined to a directory: it would leave the directory
 * ("..", separators) or cut the path short (NUL). Names come from the other side of a
 * transfer, which is not trusted to send only plain names.
 */
export function isUnsafeName (name: string): boolean {
    return !name || name === '.' || name === '..' || /[/\\\0]/.test(name)
}

/** Makes a remote name usable as a local Windows file name */
export function sanitizeName (flavor: PathFlavor, name: string): string {
    if (flavor !== 'win32') {
        return name
    }
    let result = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '')
    if (!result || WINDOWS_RESERVED.test(result)) {
        result = `_${result}`
    }
    return result
}

/** Quotes a string as one word for a POSIX shell */
export function shQuote (text: string): string {
    return `'${text.replace(/'/g, `'\\''`)}'`
}

/** "archive.tar.gz" -> ["archive", ".tar.gz"]; dotfiles keep their name whole */
export function splitExtension (name: string): [string, string] {
    const match = /^(.+?)((?:\.tar)?\.[^.\s]{1,10})$/.exec(name)
    if (!match) {
        return [name, '']
    }
    return [match[1], match[2]]
}
