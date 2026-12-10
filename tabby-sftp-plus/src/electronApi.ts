// The few Electron APIs the browser uses, behind checks: they are missing in tabby-web
// and `webUtils` only exists in newer Electron versions.

function electron (): any {
    try {
        return require('electron')
    } catch {
        return null
    }
}

/**
 * Absolute path of a file dropped from the OS file manager.
 * `File.path` was removed from Electron; `webUtils.getPathForFile` replaces it.
 */
export function pathForDroppedFile (file: File): string|null {
    const path = electron()?.webUtils?.getPathForFile?.(file) ?? (file as any).path
    return typeof path === 'string' && path ? path : null
}

export function canTrash (): boolean {
    return typeof electron()?.shell?.trashItem === 'function'
}

/** Moves a file or folder to the Recycle Bin / Trash */
export async function trashItem (path: string): Promise<void> {
    await electron().shell.trashItem(path)
}
