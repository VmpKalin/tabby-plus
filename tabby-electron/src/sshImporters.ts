import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as path from 'path'
import * as glob from 'glob'
import * as os from 'os'
import * as yaml from 'js-yaml'
import { Injectable } from '@angular/core'
import { ConfigService, PartialProfile } from 'tabby-core'
import {
    SSHProfileImporter,
    SSHProfile,
    AutoPrivateKeyLocator,
} from 'tabby-ssh'

import { ElectronService } from './services/electron.service'
import { SSHConfigEnvironment, convertSSHConfig, readSSHConfig } from './sshConfigImport'

// Function to convert an SSH Profile name into a sha256 hash-based ID
async function hashSSHProfileName (name: string) {
    const textEncoder = new TextEncoder()
    const encoded = textEncoder.encode(name)
    const hash = await crypto.subtle.digest('SHA-256', encoded)
    const hashArray = Array.from(new Uint8Array(hash))
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
}

function localUserName (): string|undefined {
    try {
        return os.userInfo().username
    } catch {
        // os.userInfo() throws if the account has no name or home directory
        return process.env.USERNAME ?? process.env.USER
    }
}

export const sshConfigEnvironment: SSHConfigEnvironment = {
    // os.homedir(), not $HOME: Windows does not set HOME
    homeDir: os.homedir(),
    platform: process.platform,
    localUser: localUserName(),
    readFile: file => {
        try {
            return fsSync.readFileSync(file, 'utf8')
        } catch {
            return null
        }
    },
    expandGlob: pattern => glob.sync(pattern, { windowsPathsNoEscape: process.platform === 'win32' }),
}

let _openSSHCache: PartialProfile<SSHProfile>[] | null = null
let _openSSHCacheSignature: string | null = null
let _openSSHCachePromise: Promise<PartialProfile<SSHProfile>[]> | null = null

interface SSHProfileDiskCache {
    // Covers the converter version and the content of every file involved, so a cache written
    // by an older converter, or for other file contents, is never served
    signature: string
    profiles: PartialProfile<SSHProfile>[]
}

@Injectable({ providedIn: 'root' })
export class OpenSSHImporter extends SSHProfileImporter {
    private diskCachePath: string

    constructor (
        electron: ElectronService,
        private config: ConfigService,
    ) {
        super()
        this.diskCachePath = path.join(electron.app.getPath('userData'), 'ssh-profiles-cache.json')
    }

    async getProfiles (): Promise<PartialProfile<SSHProfile>[]> {
        if (this.config.store.ssh?.configImport === 'off') {
            return []
        }
        if (_openSSHCachePromise) {
            return _openSSHCachePromise
        }

        const configPath = path.join(os.homedir(), '.ssh', 'config')

        _openSSHCachePromise = (async () => {
            try {
                // A missing config file reads as empty and yields no profiles
                const parsed = readSSHConfig(configPath, sshConfigEnvironment)

                if (_openSSHCache && _openSSHCacheSignature === parsed.signature) {
                    return _openSSHCache
                }

                // Try disk cache first
                try {
                    const diskCache: SSHProfileDiskCache = JSON.parse(
                        await fs.readFile(this.diskCachePath, 'utf8'),
                    )
                    if (diskCache.signature === parsed.signature && Array.isArray(diskCache.profiles)) {
                        _openSSHCache = diskCache.profiles
                        _openSSHCacheSignature = parsed.signature
                        return _openSSHCache
                    }
                } catch { /* no cache or invalid */ }

                _openSSHCache = convertSSHConfig(parsed, sshConfigEnvironment) as PartialProfile<SSHProfile>[]
                _openSSHCacheSignature = parsed.signature
                for (const warning of parsed.warnings) {
                    console.warn('~/.ssh/config import:', warning)
                }

                // Save to disk cache (fire and forget)
                fs.writeFile(this.diskCachePath, JSON.stringify({ signature: parsed.signature, profiles: _openSSHCache }))
                    .catch(() => { /* ignore write errors */ })

                return _openSSHCache
            } finally {
                _openSSHCachePromise = null
            }
        })()

        return _openSSHCachePromise
    }
}

@Injectable({ providedIn: 'root' })
export class StaticFileImporter extends SSHProfileImporter {
    private configPath: string

    constructor (
        electron: ElectronService,
    ) {
        super()
        this.configPath = path.join(electron.app.getPath('userData'), 'ssh-profiles.yaml')
    }

    async getProfiles (): Promise<PartialProfile<SSHProfile>[]> {
        const deriveID = async name => 'file-config:' + await hashSSHProfileName(name)

        if (!fsSync.existsSync(this.configPath)) {
            return []
        }

        const content = await fs.readFile(this.configPath, 'utf8')
        if (!content) {
            return []
        }

        return Promise.all((yaml.load(content) as PartialProfile<SSHProfile>[]).map(async item => ({
            ...item,
            id: await deriveID(item.name),
            type: 'ssh',
        })))
    }
}


@Injectable({ providedIn: 'root' })
export class PrivateKeyLocator extends AutoPrivateKeyLocator {
    async getKeys (): Promise<[string, Buffer][]> {
        const results: [string, Buffer][] = []
        const keysPath = path.join(os.homedir(), '.ssh')
        if (!fsSync.existsSync(keysPath)) {
            return results
        }
        for (const file of await fs.readdir(keysPath)) {
            if (/^id_[\w\d]+$/.test(file)) {
                const privateKeyContents = await fs.readFile(
                    path.join(keysPath, file),
                    { encoding: null },
                )
                results.push([file, privateKeyContents])
            }
        }
        return results
    }
}
