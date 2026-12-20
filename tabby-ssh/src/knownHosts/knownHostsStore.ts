// File access for known_hosts. Node built-ins only (no Angular / tabby imports) so it can be
// exercised against a temp directory in tabby-ssh/test/knownHosts.test.ts.
//
// Contents are read and written as latin1: one char per byte, so bytes that are not valid UTF-8
// survive a rewrite unchanged.
import * as fs from 'fs/promises'
import * as path from 'path'
import * as crypto from 'crypto'

/** The user's known_hosts: `ssh.knownHostsFile` if set (with `~` expanded), else `~/.ssh/known_hosts` */
export function resolveUserKnownHostsPath (configured: string|null|undefined, homeDir: string): string {
    const value = (configured ?? '').trim()
    if (!value) {
        return path.join(homeDir, '.ssh', 'known_hosts')
    }
    if (value === '~') {
        return homeDir
    }
    if (value.startsWith('~/') || value.startsWith('~\\')) {
        return path.join(homeDir, value.slice(2))
    }
    return value
}

/** OpenSSH's GlobalKnownHostsFile default; read-only for us */
export function systemKnownHostsPath (platform: string, env: Record<string, string|undefined>): string {
    if (platform === 'win32') {
        return path.win32.join(env.PROGRAMDATA ?? env.ProgramData ?? 'C:\\ProgramData', 'ssh', 'ssh_known_hosts')
    }
    return '/etc/ssh/ssh_known_hosts'
}

/**
 * File contents, or null if the file does not exist.
 *
 * A file that exists but cannot be read is an error: treating it as "no file" would make every
 * pinned host look unknown, and a changed key would get the ordinary first-connection prompt.
 * `tolerateUnreadable` is for the system-wide file only, which is optional and often not ours to read.
 */
export async function readKnownHostsFile (filePath: string, options?: { tolerateUnreadable?: boolean }): Promise<string|null> {
    try {
        return await fs.readFile(filePath, 'latin1')
    } catch (error) {
        const missing = ['ENOENT', 'ENOTDIR']
        if (options?.tolerateUnreadable) {
            missing.push('EACCES', 'EPERM', 'EISDIR')
        }
        if (missing.includes(error.code)) {
            return null
        }
        throw error
    }
}

/**
 * Appends bytes to the file, creating `.ssh` (0700) and the file (0600) if needed.
 * O_APPEND with a single write: existing content is never rewritten, and a concurrent
 * `ssh` appending its own line cannot be lost.
 */
export async function appendToKnownHostsFile (filePath: string, text: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const handle = await fs.open(filePath, 'a', 0o600)
    try {
        await handle.write(Buffer.from(text, 'latin1'))
    } finally {
        await handle.close()
    }
}

/**
 * Replaces the file content the way `ssh-keygen -R` does: the new content goes to a temp file in
 * the same directory, the previous file is kept as `<name>.old`, then the temp file is renamed
 * over the original. Refuses to write if the file changed since `expectedCurrent` was read.
 */
export async function rewriteKnownHostsFile (filePath: string, expectedCurrent: string, newContent: string): Promise<void> {
    // Rename would replace a symlink by a regular file; operate on what it points to
    const target = await fs.realpath(filePath)
    const current = await fs.readFile(target, 'latin1')
    if (current !== expectedCurrent) {
        throw new Error('known_hosts was modified by another program, please retry')
    }
    const mode = (await fs.stat(target)).mode & 0o777
    const temp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`
    try {
        await fs.writeFile(temp, Buffer.from(newContent, 'latin1'), { mode: 0o600, flag: 'wx' })
        await fs.chmod(temp, mode)
        await fs.copyFile(target, `${target}.old`)
        await fs.rename(temp, target)
    } catch (error) {
        await fs.unlink(temp).catch(() => null)
        throw error
    }
}
