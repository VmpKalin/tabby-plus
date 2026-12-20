/*
 * Resolves the argument of `tabby-plus ssh <target>` to a saved profile or a quick-connect
 * string. Pure: no Angular or tabby imports.
 */
import { createHash } from 'crypto'

/** The part of an SSH profile that target resolution looks at */
export interface SSHProfileLike {
    id?: string
    type: string
    name: string
    isBuiltin?: boolean
    isTemplate?: boolean
    options?: {
        host?: string
        user?: string
        port?: number
    }
}

export interface ParsedSSHTarget {
    user?: string
    host: string
    port?: number
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type SSHTargetResolution<P> =
    { kind: 'profile', profile: P, matchedBy: 'name'|'config-alias'|'host' } |
    { kind: 'quick-connect', query: string } |
    { kind: 'not-found' }

const IMPORTED_NAME_SUFFIX = ' (.ssh/config)'
const DEFAULT_SSH_PORT = 22
/** tabby-hosts gives the servers of the host files added in the Servers panel these ids */
const HOST_FILE_ID_PREFIX = 'hostfile:'

/** The id tabby-electron's importer gives the `Host <alias>` entry of ~/.ssh/config */
export function opensshConfigProfileId (alias: string): string {
    return 'openssh-config:' + createHash('sha256').update(alias, 'utf8').digest('hex')
}

/** Splits `[user@]host[:port]`, `[user@][v6]:port` or a bare IPv6 address; null if it is none of these */
export function parseSSHTarget (target: string): ParsedSSHTarget|null {
    let rest = target.trim().replace(/^ssh:\/\//i, '').replace(/\/$/, '')
    // A leading dash would be an option, not a host; whitespace cannot be part of either
    if (!rest || rest.startsWith('-') || /\s/.test(rest)) {
        return null
    }

    let user: string|undefined = undefined
    const at = rest.lastIndexOf('@')
    if (at !== -1) {
        user = rest.substring(0, at)
        rest = rest.substring(at + 1)
        if (!user) {
            return null
        }
    }

    let host = rest
    let portText: string|undefined = undefined
    const bracketed = /^\[([0-9a-f:.%\w]+)\](?::(\d+))?$/i.exec(rest)
    if (bracketed) {
        host = bracketed[1]
        portText = bracketed[2]
    } else if (rest.split(':').length === 2) {
        [host, portText] = rest.split(':')
    }

    const isIPv6 = host.includes(':')
    if (!host || !isIPv6 && !/^[\w.-]+$/.test(host) || isIPv6 && !/^[0-9a-f:.%\w]+$/i.test(host)) {
        return null
    }

    let port: number|undefined = undefined
    if (portText !== undefined) {
        port = parseInt(portText, 10)
        if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
            return null
        }
    }

    return { user, host, port }
}

function configAlias (profile: SSHProfileLike): string|null {
    return profile.name.endsWith(IMPORTED_NAME_SUFFIX)
        ? profile.name.substring(0, profile.name.length - IMPORTED_NAME_SUFFIX.length)
        : null
}

/**
 * A bare word that is not a saved alias is far more likely a typo than a machine, so it is
 * only connected to directly when it looks like an address.
 */
function looksLikeAddress (parsed: ParsedSSHTarget): boolean {
    return !!parsed.user || parsed.port !== undefined || parsed.host.includes('.') || parsed.host.includes(':') || parsed.host.toLowerCase() === 'localhost'
}

function findProfile<P extends SSHProfileLike> (target: string, parsed: ParsedSSHTarget|null, candidates: readonly P[]): SSHTargetResolution<P>|null {
    const lower = target.toLowerCase()

    let profile = candidates.find(x => x.name === target)
    if (profile) {
        return { kind: 'profile', profile, matchedBy: 'name' }
    }

    const importedId = opensshConfigProfileId(target)
    profile = candidates.find(x => x.id === importedId || configAlias(x) === target)
    if (profile) {
        return { kind: 'profile', profile, matchedBy: 'config-alias' }
    }

    profile = candidates.find(x => x.name.toLowerCase() === lower)
    if (profile) {
        return { kind: 'profile', profile, matchedBy: 'name' }
    }

    profile = candidates.find(x => configAlias(x)?.toLowerCase() === lower)
    if (profile) {
        return { kind: 'profile', profile, matchedBy: 'config-alias' }
    }

    if (!parsed) {
        return null
    }
    profile = candidates.find(x =>
        x.options?.host?.toLowerCase() === parsed.host.toLowerCase() &&
        (parsed.user === undefined || x.options.user === parsed.user) &&
        (parsed.port === undefined || (x.options.port ?? DEFAULT_SSH_PORT) === parsed.port))
    return profile ? { kind: 'profile', profile, matchedBy: 'host' } : null
}

/**
 * Order: exact profile name, `~/.ssh/config` alias (by the importer's id or its name suffix),
 * the same two ignoring case, a profile whose host (and user/port, if given) equals the
 * target, then quick connect for `[user@]host[:port]`. The user's own profiles win over
 * imported ones within a step.
 *
 * Servers from added host files are only looked at when none of the user's saved profiles and
 * no `~/.ssh/config` host matched in any of these steps: a file from elsewhere must not take over
 * a name or an address the user already has, and send the connection its own way.
 */
export function resolveSSHTarget<P extends SSHProfileLike> (target: string, profiles: readonly P[]): SSHTargetResolution<P> {
    target = target.trim()
    if (!target) {
        return { kind: 'not-found' }
    }

    const candidates = profiles
        .filter(x => x.type === 'ssh' && !x.isTemplate)
        .sort((a, b) => (a.isBuiltin ? 1 : 0) - (b.isBuiltin ? 1 : 0))
    const isFromHostFile = (x: P) => !!x.id?.startsWith(HOST_FILE_ID_PREFIX)
    const parsed = parseSSHTarget(target)

    for (const group of [candidates.filter(x => !isFromHostFile(x)), candidates.filter(isFromHostFile)]) {
        const found = findProfile(target, parsed, group)
        if (found) {
            return found
        }
    }
    if (!parsed) {
        return { kind: 'not-found' }
    }

    if (looksLikeAddress(parsed)) {
        const isIPv6 = parsed.host.includes(':')
        // tabby-ssh's quick connect needs an explicit port after a bracketed address
        const port = parsed.port ?? (isIPv6 ? DEFAULT_SSH_PORT : undefined)
        return {
            kind: 'quick-connect',
            query: (parsed.user ? `${parsed.user}@` : '') + (isIPv6 ? `[${parsed.host}]` : parsed.host) + (port !== undefined ? `:${port}` : ''),
        }
    }

    return { kind: 'not-found' }
}
