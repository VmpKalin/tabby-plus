import { createHash } from 'crypto'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Injectable } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { OpenSSHImporter, SSHConfigEnvironment, SSH_CONFIG_NAME_SUFFIX, convertSSHConfig, parseProxyJump, readSSHConfig, sshConfigEnvironment } from 'tabby-electron'

import { HostFileFormat, detectFormat, parseHosts } from '../model/hostFile'
import { BuiltProfiles, HostFileSource, HostProfile, HostRow, adoptSSHConfigProfiles, applyDefaults, profilesFromHosts, sourceLabel } from '../model/profiles'

/** Far above any hand-written list; keeps a wrongly picked file from blocking the window */
const MAX_FILE_SIZE = 4 * 1024 * 1024

export interface HostSection {
    id: string
    label: string
    path: string
    /** null for ~/.ssh/config, which is always there */
    source: HostFileSource|null
    format: HostFileFormat|null
    rows: HostRow[]
    hidden: HostProfile[]
    warnings: string[]
    error: 'missing'|'unreadable'|'too-large'|null
}

interface CacheEntry {
    signature: string
    section: HostSection
}

/**
 * How an added SSH config and what it includes are read: regular files of a sane size only. A
 * pipe or a device would block the window, a huge file would be read on every start.
 */
const addedFileEnvironment: SSHConfigEnvironment = {
    ...sshConfigEnvironment,
    readFile: file => {
        try {
            const stat = fsSync.statSync(file)
            return stat.isFile() && stat.size <= MAX_FILE_SIZE ? fsSync.readFileSync(file, 'utf8') : null
        } catch {
            return null
        }
    },
}

export function expandHome (file: string): string {
    return /^~[\\/]/.test(file) ? path.join(os.homedir(), file.slice(2)) : file
}

/** Reads the host files the user added and keeps what came out of them */
@Injectable({ providedIn: 'root' })
export class HostFilesService {
    private cache = new Map<string, CacheEntry>()
    private openSSHSection: HostSection|null = null

    constructor (
        private config: ConfigService,
        private openSSH: OpenSSHImporter,
    ) { }

    get sources (): HostFileSource[] {
        return this.config.store.hostFiles?.sources ?? []
    }

    /** Every section of the panel; an unchanged file yields the same object as before */
    async getSections (): Promise<HostSection[]> {
        const sections = await this.getSourceSections()
        const own = await this.getOpenSSHSection()
        return own ? [own, ...sections] : sections
    }

    /** Profiles of the added files, including the jump hosts they need */
    async getProfiles (): Promise<HostProfile[]> {
        return (await this.getSourceSections()).flatMap(x => [...x.rows.map(row => row.profile), ...x.hidden])
    }

    /** Adds a file; false if it is already listed */
    async add (file: string): Promise<boolean> {
        const known = [path.join(os.homedir(), '.ssh', 'config'), ...this.sources.map(x => path.resolve(expandHome(x.path)))]
        if (known.includes(path.resolve(file))) {
            return false
        }
        const source: HostFileSource = { id: Math.random().toString(36).slice(2, 10), path: file }
        this.config.store.hostFiles.sources = [...this.sources, source]
        await this.config.save()
        return true
    }

    /** Takes the file off the list; the file itself stays */
    async remove (id: string): Promise<void> {
        this.cache.delete(id)
        this.config.store.hostFiles.sources = this.sources.filter(x => x.id !== id)
        await this.config.save()
    }

    async update (source: HostFileSource): Promise<void> {
        this.config.store.hostFiles.sources = this.sources.map(x => x.id === source.id ? source : x)
        await this.config.save()
    }

    /** Usual places of host files that exist here and are not listed yet */
    async suggestions (): Promise<string[]> {
        const candidates = process.platform === 'win32'
            ? [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')]
            : ['/etc/hosts', '/etc/ansible/hosts']
        const result: string[] = []
        for (const file of candidates) {
            if (!this.sources.some(x => x.path === file) && await fs.access(file).then(() => true, () => false)) {
                result.push(file)
            }
        }
        return result
    }

    private async getSourceSections (): Promise<HostSection[]> {
        // One file that cannot be read must not take the others with it
        return Promise.all(this.sources.map(x => this.load(x).catch(() => this.failed(x))))
    }

    private failed (source: HostFileSource): HostSection {
        return {
            id: source.id,
            label: sourceLabel(source.path),
            path: source.path,
            source,
            format: null,
            rows: [],
            hidden: [],
            warnings: [],
            error: 'unreadable',
        }
    }

    private async getOpenSSHSection (): Promise<HostSection|null> {
        if (this.config.store.ssh?.configImport === 'off') {
            return null
        }
        const profiles = await this.openSSH.getProfiles()
        const rows = profiles
            .filter(x => x.name.endsWith(SSH_CONFIG_NAME_SUFFIX))
            // The profile keeps its own name and id; only the list drops the suffix
            .map(x => ({ profile: x as HostProfile, aliases: [], groups: [] }))
        const previous = this.openSSHSection
        if (previous && previous.rows.length === rows.length && previous.rows.every((x, i) => x.profile === rows[i].profile)) {
            return previous
        }
        this.openSSHSection = {
            id: 'openssh',
            label: '~/.ssh/config',
            path: path.join(os.homedir(), '.ssh', 'config'),
            source: null,
            format: 'ssh-config',
            rows,
            hidden: [],
            warnings: [],
            error: null,
        }
        return this.openSSHSection
    }

    private async load (stored: HostFileSource): Promise<HostSection> {
        const source: HostFileSource = {
            id: stored.id,
            path: stored.path,
            user: stored.user,
            port: stored.port,
            privateKey: stored.privateKey,
            jumpHost: stored.jumpHost,
        }
        const file = expandHome(source.path)
        const { text, error } = await this.read(file)
        const format = text === null ? null : detectFormat(file, text)
        // Restricted: an added file says where servers are, it does not get to run or forward anything
        const sshConfig = format === 'ssh-config' ? readSSHConfig(file, addedFileEnvironment, { restricted: true }) : null

        // A digest, not the text: the file may hold secrets, which should not stay in memory for this
        const signature = JSON.stringify([source, error, sshConfig?.signature ?? (text === null ? null : createHash('sha256').update(text, 'utf8').digest('hex'))])
        const cached = this.cache.get(source.id)
        if (cached?.signature === signature) {
            return cached.section
        }

        let built: BuiltProfiles = { rows: [], hidden: [] }
        let warnings: string[] = []
        if (sshConfig) {
            built = adoptSSHConfigProfiles(source, convertSSHConfig(sshConfig, addedFileEnvironment), SSH_CONFIG_NAME_SUFFIX)
            warnings = [...sshConfig.warnings]
        } else if (format && format !== 'ssh-config') {
            const parsed = parseHosts(format, text!)
            built = profilesFromHosts(source, parsed.hosts, parseProxyJump, expandHome)
            warnings = parsed.warnings
        }
        applyDefaults(source, built, expandHome)

        const section: HostSection = {
            id: source.id,
            label: sourceLabel(source.path),
            path: source.path,
            source,
            format,
            ...built,
            warnings,
            error,
        }
        this.cache.set(source.id, { signature, section })
        return section
    }

    private async read (file: string): Promise<{ text: string|null, error: HostSection['error'] }> {
        try {
            const stat = await fs.stat(file)
            if (!stat.isFile()) {
                return { text: null, error: 'unreadable' }
            }
            if (stat.size > MAX_FILE_SIZE) {
                return { text: null, error: 'too-large' }
            }
            return { text: await fs.readFile(file, 'utf8'), error: null }
        } catch (error) {
            return { text: null, error: error.code === 'ENOENT' ? 'missing' : 'unreadable' }
        }
    }
}
