/** Turns the content of a host file into SSH profiles. Pure. */
import { createHash } from 'crypto'
import { HostEntry, isValidHost, isValidUser, plainText } from './hosts'

/** A host file the user added, as kept in the config */
export interface HostFileSource {
    id: string
    path: string
    /** Used for servers whose file entry does not say otherwise */
    user?: string|null
    port?: number|null
    privateKey?: string|null
    /** Profile id */
    jumpHost?: string|null
}

export interface HostProfileOptions {
    host: string
    port?: number
    user?: string
    privateKeys?: string[]
    jumpHost?: string
    proxyCommand?: string
}

export interface HostProfile {
    id: string
    name: string
    type: 'ssh'
    group: string
    icon: string
    options: HostProfileOptions
}

/** One row of the panel */
export interface HostRow {
    profile: HostProfile
    aliases: string[]
    groups: string[]
}

export interface JumpHop {
    user?: string
    host: string
    port?: number
}

const HOST_ICON = 'fas fa-server'
const ID_PREFIX = 'hostfile:'

export function hostProfileId (sourceId: string, key: string): string {
    return `${ID_PREFIX}${sourceId}:${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`
}

export function isHostFileProfile (id: string|undefined): boolean {
    return !!id?.startsWith(ID_PREFIX)
}

/** "hosts (prod)": the folder tells several files of the same name apart */
export function sourceLabel (path: string): string {
    const parts = path.split(/[\\/]/).filter(x => x)
    const name = parts.pop() ?? path
    const folder = parts.pop()
    return folder ? `${name} (${folder})` : name
}

export interface BuiltProfiles {
    rows: HostRow[]
    /** Jump hosts that are only named in a ProxyJump: needed to connect, not listed */
    hidden: HostProfile[]
}

export function profilesFromHosts (source: HostFileSource, hosts: HostEntry[], parseJump: (value: string) => JumpHop[]|null, expandHome: (path: string) => string): BuiltProfiles {
    const group = sourceLabel(source.path)
    const hidden = new Map<string, HostProfile>()

    const jumpProfile = (value: string): string|undefined => {
        let previous: string|undefined = undefined
        let chain = ''
        const hops = parseJump(value) ?? []
        if (hops.some(hop => !isValidHost(hop.host) || hop.user !== undefined && !isValidUser(hop.user))) {
            return undefined
        }
        for (const hop of hops) {
            chain += `,${hop.user ?? ''}@${hop.host}:${hop.port ?? ''}`
            const id = hostProfileId(source.id, `jump:${chain}`)
            const options: HostProfileOptions = { host: hop.host }
            if (hop.user) {
                options.user = hop.user
            }
            if (hop.port) {
                options.port = hop.port
            }
            if (previous) {
                options.jumpHost = previous
            }
            hidden.set(id, { id, name: `${hop.host} (jump)`, type: 'ssh', group, icon: HOST_ICON, options })
            previous = id
        }
        return previous
    }

    const rows = hosts.map((host): HostRow => {
        const options: HostProfileOptions = { host: host.address }
        if (host.port) {
            options.port = host.port
        }
        if (host.user) {
            options.user = host.user
        }
        if (host.privateKey) {
            options.privateKeys = [expandHome(host.privateKey)]
        }
        const jump = host.jump ? jumpProfile(host.jump) : undefined
        if (jump) {
            options.jumpHost = jump
        }
        return {
            profile: { id: hostProfileId(source.id, host.name), name: host.name, type: 'ssh', group, icon: HOST_ICON, options },
            aliases: host.aliases,
            groups: host.groups,
        }
    })
    return { rows, hidden: [...hidden.values()] }
}

/**
 * Gives profiles made by the ~/.ssh/config converter ids, names and a group of this file.
 *
 * The converter is run in its restricted mode for added files; what a file from elsewhere must
 * not decide is taken off here once more, so that this does not rest on the caller alone.
 */
export function adoptSSHConfigProfiles (source: HostFileSource, profiles: { id: string, name: string, options: any }[], nameSuffix: string): BuiltProfiles {
    const group = sourceLabel(source.path)
    const rows: HostRow[] = []
    const hidden: HostProfile[] = []
    for (const original of profiles) {
        const listed = original.name.endsWith(nameSuffix)
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { proxyCommand, agentForward, x11, forwardedPorts, ...options } = original.options
        if (options.jumpHost) {
            options.jumpHost = hostProfileId(source.id, options.jumpHost)
        }
        const profile: HostProfile = {
            id: hostProfileId(source.id, original.id),
            name: plainText(listed ? original.name.slice(0, -nameSuffix.length) : original.name),
            type: 'ssh',
            group,
            icon: HOST_ICON,
            options,
        }
        if (listed) {
            rows.push({ profile, aliases: [], groups: [] })
        } else {
            hidden.push(profile)
        }
    }
    return { rows, hidden }
}

/** Fills in what the file leaves open with the defaults the user set for it */
export function applyDefaults (source: HostFileSource, built: BuiltProfiles, expandHome: (path: string) => string): void {
    const all = [...built.rows.map(x => x.profile), ...built.hidden]
    const byId = new Map(all.map(x => [x.id, x]))
    // The jump host, and whatever it goes through itself, must not be sent through itself
    const onTheWay = new Set<string>()
    let next = source.jumpHost ?? undefined
    while (next && !onTheWay.has(next)) {
        onTheWay.add(next)
        next = byId.get(next)?.options.jumpHost
    }
    for (const { id, options } of all) {
        if (source.user) {
            options.user ??= source.user
        }
        if (source.port) {
            options.port ??= source.port
        }
        if (source.privateKey) {
            options.privateKeys ??= [expandHome(source.privateKey)]
        }
        if (source.jumpHost && !options.jumpHost && !options.proxyCommand && !onTheWay.has(id)) {
            options.jumpHost = source.jumpHost
        }
    }
}

/** Every word has to occur somewhere in the row */
export function matchesFilter (row: HostRow, filter: string): boolean {
    const { name, options } = row.profile
    const text = [name, options.user, options.host, options.port, ...row.aliases, ...row.groups].filter(x => x !== undefined).join(' ').toLowerCase()
    return filter.toLowerCase().split(/\s+/).every(word => text.includes(word))
}
