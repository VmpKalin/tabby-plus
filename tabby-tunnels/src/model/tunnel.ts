// Pure module (unit-tested): the saved tunnel, its validation and its mapping to tabby-ssh forwards.
import { addressesOverlap, classifyBindAddress, cleanAddress, formatEndpoint, isValidHost } from './address'

export type TunnelType = 'Local'|'Remote'|'Dynamic'
export const TUNNEL_TYPES: TunnelType[] = ['Local', 'Remote', 'Dynamic']

export const DEFAULT_BIND_ADDRESS = '127.0.0.1'
const MAX_NAME_LENGTH = 100
const MAX_DESCRIPTION_LENGTH = 500

/**
 * A saved port forward. Holds no credentials: those come from the SSH profile.
 *
 * Local: listen here on bindAddress:listenPort, connect from the server to targetHost:targetPort.
 * Remote: the server listens on bindAddress:listenPort, connections go to targetHost:targetPort from here.
 * Dynamic: SOCKS5 proxy here on bindAddress:listenPort; the target fields are unused.
 */
export interface Tunnel {
    id: string
    name: string
    /** Id of an SSH profile; its jump hosts, keys and passwords are used as they are */
    profileId: string
    type: TunnelType
    bindAddress: string
    listenPort: number
    targetHost: string
    targetPort: number
    /** Must be ticked for a listening address other machines can reach */
    allowNonLoopback: boolean
    autoStart: boolean
    autoReconnect: boolean
    description: string
}

/** The shape of `ForwardedPortConfig` in tabby-ssh */
export interface ForwardConfig {
    type: string
    host: string
    port: number
    targetAddress: string
    targetPort: number
    description: string
}

export interface TunnelIssue {
    field: 'name'|'profileId'|'type'|'bindAddress'|'listenPort'|'targetHost'|'targetPort'|'description'
    level: 'error'|'warning'
    message: string
}

export function newTunnel (id: string): Tunnel {
    return {
        id,
        name: '',
        profileId: '',
        type: 'Local',
        bindAddress: DEFAULT_BIND_ADDRESS,
        listenPort: 0,
        targetHost: '',
        targetPort: 0,
        allowNonLoopback: false,
        autoStart: false,
        autoReconnect: false,
        description: '',
    }
}

function text (value: unknown, maxLength: number): string {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function port (value: unknown): number {
    const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
    return typeof number === 'number' && Number.isInteger(number) && number >= 0 ? number : NaN
}

/**
 * Reads one entry of the config (or of a form). Only the known fields survive, so nothing
 * else - a pasted password, say - can end up stored with a tunnel. Returns null for garbage.
 */
export function normalizeTunnel (raw: unknown): Tunnel|null {
    if (!raw || typeof raw !== 'object') {
        return null
    }
    const source = raw as Record<string, unknown>
    const id = text(source.id, 100)
    if (!id) {
        return null
    }
    const type = TUNNEL_TYPES.find(x => x === source.type) ?? 'Local'
    const listenPort = port(source.listenPort)
    const targetPort = port(source.targetPort)
    return {
        id,
        name: text(source.name, MAX_NAME_LENGTH),
        profileId: text(source.profileId, 200),
        type,
        bindAddress: text(source.bindAddress, 255) || DEFAULT_BIND_ADDRESS,
        listenPort: Number.isNaN(listenPort) ? 0 : listenPort,
        targetHost: type === 'Dynamic' ? '' : text(source.targetHost, 255),
        targetPort: type === 'Dynamic' || Number.isNaN(targetPort) ? 0 : targetPort,
        allowNonLoopback: source.allowNonLoopback === true,
        autoStart: source.autoStart === true,
        autoReconnect: source.autoReconnect === true,
        description: text(source.description, MAX_DESCRIPTION_LENGTH),
    }
}

export function normalizeTunnels (raw: unknown): Tunnel[] {
    const result: Tunnel[] = []
    const seen = new Set<string>()
    for (const item of Array.isArray(raw) ? raw : []) {
        const tunnel = normalizeTunnel(item)
        if (tunnel && !seen.has(tunnel.id)) {
            seen.add(tunnel.id)
            result.push(tunnel)
        }
    }
    return result
}

function validPort (value: number, min: number): boolean {
    return Number.isInteger(value) && value >= min && value <= 65535
}

/** Who can reach the listening side, in words. Null for a loopback address. */
export function exposureWarning (tunnel: Pick<Tunnel, 'type'|'bindAddress'>): string|null {
    const kind = classifyBindAddress(tunnel.bindAddress)
    if (kind !== 'any' && kind !== 'other') {
        return null
    }
    const where = kind === 'any' ? 'every network interface' : cleanAddress(tunnel.bindAddress)
    if (tunnel.type === 'Remote') {
        return `The server will listen on ${where}: anyone who can reach the server on that port gets a connection into this computer's network. The server must allow it (GatewayPorts).`
    }
    if (tunnel.type === 'Dynamic') {
        return `Listening on ${where}: other machines on your network can use this proxy to reach anything the server can reach, without a password.`
    }
    return `Listening on ${where}: other machines on your network can connect through this tunnel, without a password.`
}

export function validateTunnel (tunnel: Tunnel): TunnelIssue[] {
    const issues: TunnelIssue[] = []
    const error = (field: TunnelIssue['field'], message: string) => issues.push({ field, level: 'error', message })
    const warning = (field: TunnelIssue['field'], message: string) => issues.push({ field, level: 'warning', message })

    if (!tunnel.name.trim()) {
        error('name', 'Give the tunnel a name')
    }
    if (!tunnel.profileId) {
        error('profileId', 'Choose the SSH profile to connect through')
    }
    if (!TUNNEL_TYPES.includes(tunnel.type)) {
        error('type', 'Unknown tunnel type')
    }

    const bindClass = classifyBindAddress(tunnel.bindAddress)
    if (bindClass === 'invalid') {
        error('bindAddress', 'The listening address must be an IP address such as 127.0.0.1 or ::1')
    } else if (bindClass !== 'loopback') {
        const exposure = exposureWarning(tunnel) ?? ''
        if (tunnel.allowNonLoopback) {
            warning('bindAddress', exposure)
        } else {
            error('bindAddress', `${exposure} Tick "Allow connections from other machines" to confirm, or use 127.0.0.1.`)
        }
    }

    // A local listener on port 0 would get a random port: a tunnel must never end up on a port nobody chose
    const minListenPort = tunnel.type === 'Remote' ? 0 : 1
    if (!validPort(tunnel.listenPort, minListenPort)) {
        error('listenPort', `The listening port must be a number from ${minListenPort} to 65535`)
    } else if (tunnel.type !== 'Remote' && tunnel.listenPort < 1024) {
        warning('listenPort', 'Ports below 1024 need administrator rights on some systems')
    } else if (tunnel.type === 'Remote' && tunnel.listenPort === 0) {
        warning('listenPort', 'Port 0 lets the server pick a free port; it is shown once the tunnel is on')
    }

    if (tunnel.type !== 'Dynamic') {
        if (!tunnel.targetHost.trim()) {
            error('targetHost', 'Enter the host to connect to')
        } else if (!isValidHost(tunnel.targetHost)) {
            error('targetHost', 'The target must be a host name or an IP address')
        }
        if (!validPort(tunnel.targetPort, 1)) {
            error('targetPort', 'The target port must be a number from 1 to 65535')
        }
    }
    if (tunnel.description.length > MAX_DESCRIPTION_LENGTH) {
        error('description', 'The description is too long')
    }
    return issues
}

export function blockingIssues (tunnel: Tunnel): TunnelIssue[] {
    return validateTunnel(tunnel).filter(x => x.level === 'error')
}

interface Binding {
    type: TunnelType
    profileId: string
    bindAddress: string
    listenPort: number
}

/**
 * Two tunnels that cannot be on at the same time. Local and dynamic tunnels all listen on this
 * machine, whatever profile they use; remote ones listen on their server.
 */
export function bindingsConflict (a: Binding, b: Binding): boolean {
    if (!a.listenPort || Number(a.listenPort) !== Number(b.listenPort)) {
        return false
    }
    const remoteA = a.type === 'Remote'
    const remoteB = b.type === 'Remote'
    if (remoteA !== remoteB || remoteA && a.profileId !== b.profileId) {
        return false
    }
    return addressesOverlap(a.bindAddress, b.bindAddress)
}

/** For every tunnel that shares its listening port with others: the names of those others */
export function findConflicts (tunnels: readonly Tunnel[]): Map<string, string[]> {
    const result = new Map<string, string[]>()
    for (const tunnel of tunnels) {
        const others = tunnels.filter(x => x.id !== tunnel.id && bindingsConflict(tunnel, x)).map(x => x.name || x.id)
        if (others.length) {
            result.set(tunnel.id, others)
        }
    }
    return result
}

// --- display ---

export function typeLabel (type: TunnelType): string {
    switch (type) {
        case 'Local': return 'Local (-L)'
        case 'Remote': return 'Remote (-R)'
        case 'Dynamic': return 'Dynamic SOCKS (-D)'
    }
}

function friendlyLocalHost (address: string): string {
    const value = cleanAddress(address)
    const kind = classifyBindAddress(value)
    // Something listening on every interface is reached from this machine as localhost
    return value === '127.0.0.1' || value === 'localhost' || kind === 'any' ? 'localhost' : value
}

/**
 * What to paste into a client: `localhost:15432`. For a remote tunnel it is the address on the
 * server. `boundPort` is the port the server picked when 0 was asked for.
 */
export function connectAddress (tunnel: Pick<Tunnel, 'type'|'bindAddress'|'listenPort'>, boundPort?: number|null): string {
    const listenPort = boundPort && boundPort > 0 ? boundPort : tunnel.listenPort
    if (tunnel.type === 'Remote') {
        return formatEndpoint(cleanAddress(tunnel.bindAddress), listenPort)
    }
    return formatEndpoint(friendlyLocalHost(tunnel.bindAddress), listenPort)
}

export function describeRoute (tunnel: Pick<Tunnel, 'type'|'bindAddress'|'listenPort'|'targetHost'|'targetPort'>, boundPort?: number|null): string {
    const listen = connectAddress(tunnel, boundPort)
    switch (tunnel.type) {
        case 'Local': return `${listen} → ${formatEndpoint(cleanAddress(tunnel.targetHost), tunnel.targetPort)}`
        case 'Remote': return `server ${listen} → ${formatEndpoint(cleanAddress(tunnel.targetHost), tunnel.targetPort)} here`
        case 'Dynamic': return `SOCKS5 proxy on ${listen}`
    }
}

/** The same forward as an `ssh` command line option, for people who think in those */
export function openSSHOption (tunnel: Pick<Tunnel, 'type'|'bindAddress'|'listenPort'|'targetHost'|'targetPort'>): string {
    const listen = formatEndpoint(cleanAddress(tunnel.bindAddress), tunnel.listenPort)
    switch (tunnel.type) {
        case 'Local': return `-L ${listen}:${formatEndpoint(cleanAddress(tunnel.targetHost), tunnel.targetPort)}`
        case 'Remote': return `-R ${listen}:${formatEndpoint(cleanAddress(tunnel.targetHost), tunnel.targetPort)}`
        case 'Dynamic': return `-D ${listen}`
    }
}

// --- tabby-ssh forwards ---

export function toForwardConfig (tunnel: Tunnel): ForwardConfig {
    const dynamic = tunnel.type === 'Dynamic'
    return {
        type: tunnel.type,
        host: cleanAddress(tunnel.bindAddress) === '*' ? '0.0.0.0' : cleanAddress(tunnel.bindAddress),
        port: Number(tunnel.listenPort),
        targetAddress: dynamic ? '' : cleanAddress(tunnel.targetHost),
        targetPort: dynamic ? 0 : Number(tunnel.targetPort),
        description: tunnel.name,
    }
}

/** A tunnel for a forward that is defined on a profile. The profile itself is not touched. */
export function fromForwardConfig (forward: Partial<ForwardConfig>, profile: { id: string, name: string }, id: string): Tunnel {
    const type = TUNNEL_TYPES.find(x => x === forward.type) ?? 'Local'
    const tunnel = normalizeTunnel({
        id,
        profileId: profile.id,
        type,
        bindAddress: forward.host,
        listenPort: forward.port,
        targetHost: forward.targetAddress,
        targetPort: forward.targetPort,
        description: forward.description,
    })!
    tunnel.name = `${profile.name}: ${text(forward.description, 60) || describeRoute(tunnel)}`.slice(0, MAX_NAME_LENGTH)
    return tunnel
}

/** Same listener and same destination */
export function sameForward (a: ForwardConfig, b: ForwardConfig): boolean {
    const side = (x: ForwardConfig) => x.type === 'Remote'
    if (a.type !== b.type || side(a) !== side(b) || Number(a.port) !== Number(b.port) || cleanAddress(a.host) !== cleanAddress(b.host)) {
        return false
    }
    return a.type === 'Dynamic' || cleanAddress(a.targetAddress) === cleanAddress(b.targetAddress) && Number(a.targetPort) === Number(b.targetPort)
}

export interface ForwardSuggestion {
    profileId: string
    profileName: string
    forward: ForwardConfig
    /** A saved tunnel with the same profile, listener and target exists already */
    saved: boolean
    label: string
}

/** Forwards configured on SSH profiles, offered for saving as tunnels */
export function suggestionsFromProfiles (
    profiles: readonly { id?: string, name: string, options?: { forwardedPorts?: unknown } }[],
    tunnels: readonly Tunnel[],
): ForwardSuggestion[] {
    const result: ForwardSuggestion[] = []
    for (const profile of profiles) {
        const forwards = profile.options?.forwardedPorts
        if (!profile.id || !Array.isArray(forwards)) {
            continue
        }
        for (const forward of forwards) {
            if (!forward || typeof forward !== 'object') {
                continue
            }
            const tunnel = fromForwardConfig(forward as Partial<ForwardConfig>, { id: profile.id, name: profile.name }, 'suggestion')
            const config = toForwardConfig(tunnel)
            result.push({
                profileId: profile.id,
                profileName: profile.name,
                forward: config,
                saved: tunnels.some(x => x.profileId === profile.id && sameForward(toForwardConfig(x), config)),
                label: describeRoute(tunnel),
            })
        }
    }
    return result
}
