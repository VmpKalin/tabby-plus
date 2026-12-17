/** What every host file reader produces */
export interface HostEntry {
    /** Unique within the file */
    name: string
    address: string
    port?: number
    user?: string
    privateKey?: string
    /** ProxyJump value: `[user@]host[:port][,…]` */
    jump?: string
    /** Other names of the same server */
    aliases: string[]
    /** Inventory groups, the most specific first */
    groups: string[]
}

export interface ParsedHosts {
    hosts: HostEntry[]
    warnings: string[]
}

/** A pattern like web[0001:9999] must not flood the application */
export const MAX_HOSTS = 5000

export function parsePort (value: string|number|undefined): number|undefined {
    const text = String(value ?? '')
    const port = /^\d{1,5}$/.test(text) ? parseInt(text, 10) : 0
    return port >= 1 && port <= 65535 ? port : undefined
}

/** Makes names unique, so that each server keeps an id of its own, and applies the size limit */
export function finish (hosts: HostEntry[], warnings: string[]): ParsedHosts {
    const result: HostEntry[] = []
    const names = new Set<string>()
    const seen = new Set<string>()
    for (const host of hosts) {
        const key = JSON.stringify([host.name, host.address, host.port, host.user])
        if (seen.has(key)) {
            continue
        }
        seen.add(key)
        let name = host.name
        if (names.has(name)) {
            name = `${host.name} (${host.user ? host.user + '@' : ''}${host.address}${host.port ? `:${host.port}` : ''})`
        }
        names.add(name)
        result.push({ ...host, name })
    }
    if (result.length > MAX_HOSTS) {
        warnings.push(`Only the first ${MAX_HOSTS} of ${result.length} servers are shown`)
        result.length = MAX_HOSTS
    }
    return { hosts: result, warnings }
}
