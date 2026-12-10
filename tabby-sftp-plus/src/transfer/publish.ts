export interface ReplaceOps {
    rename: (from: string, to: string) => Promise<void>
    exists: (path: string) => Promise<boolean>
    unlink: (path: string) => Promise<void>
}

/**
 * Moves a finished upload over `to`. SFTP v3 rename refuses to replace an existing file on
 * most servers, so the old file is moved aside first and only deleted once the new one is
 * in place. If anything fails the error says where the pieces are.
 */
export async function replaceFile (ops: ReplaceOps, from: string, to: string, backup: string): Promise<void> {
    try {
        await ops.rename(from, to)
        return
    } catch (error) {
        // Only go on when the failure is clearly "destination exists": both files still there
        if (!await ops.exists(to).catch(() => false) || !await ops.exists(from).catch(() => false)) {
            throw error
        }
    }

    await ops.rename(to, backup)
    try {
        await ops.rename(from, to)
    } catch (error) {
        try {
            await ops.rename(backup, to)
        } catch {
            throw new Error(`Could not replace ${to}. The original is at ${backup}, the new file at ${from}. ${error}`)
        }
        throw error
    }
    // The new file is in place; a leftover backup is clutter, not data loss
    await ops.unlink(backup).catch(() => null)
}
