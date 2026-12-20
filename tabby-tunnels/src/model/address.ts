// Pure module (unit-tested): what a listening address means for who can reach the tunnel.

/**
 * - `loopback`: only this machine can connect
 * - `any`: every network interface (0.0.0.0, ::, *)
 * - `other`: one specific non-loopback address, or a host name that cannot be judged
 * - `invalid`: not an address
 */
export type BindAddressClass = 'loopback'|'any'|'other'|'invalid'

/** Trimmed, lower case, without the brackets and zone id an IPv6 literal may carry */
export function cleanAddress (address: string): string {
    let value = address.trim().toLowerCase()
    if (value.startsWith('[') && value.endsWith(']')) {
        value = value.slice(1, -1)
    }
    const zone = value.indexOf('%')
    if (zone > 0 && value.includes(':')) {
        value = value.slice(0, zone)
    }
    return value
}

export function parseIPv4 (text: string): number[]|null {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
    if (!match) {
        return null
    }
    const octets = match.slice(1).map(Number)
    return octets.every(x => x <= 255) ? octets : null
}

/** The eight 16-bit groups of an IPv6 address, or null */
export function parseIPv6 (text: string): number[]|null {
    if (!text.includes(':') || !/^[0-9a-f:.]+$/.test(text)) {
        return null
    }
    let source = text
    const tail: number[] = []
    if (source.includes('.')) {
        // IPv4 in the last 32 bits, as in ::ffff:127.0.0.1
        const cut = source.lastIndexOf(':')
        const v4 = parseIPv4(source.slice(cut + 1))
        if (!v4) {
            return null
        }
        tail.push(v4[0] << 8 | v4[1], v4[2] << 8 | v4[3])
        source = source.slice(0, cut + 1)
        // "::" before the IPv4 part is the zero run and stays; a single colon was only the separator
        if (!source.endsWith('::')) {
            source = source.slice(0, -1)
            if (!source) {
                return null
            }
        }
    }
    const halves = source.split('::')
    if (halves.length > 2) {
        return null
    }
    const groups = (part: string): number[]|null => {
        if (!part) {
            return []
        }
        const result: number[] = []
        for (const group of part.split(':')) {
            if (!/^[0-9a-f]{1,4}$/.test(group)) {
                return null
            }
            result.push(parseInt(group, 16))
        }
        return result
    }
    const head = groups(halves[0])
    const rest = halves.length === 2 ? groups(halves[1]) : []
    if (!head || !rest) {
        return null
    }
    const wanted = 8 - tail.length
    if (halves.length === 2) {
        const missing = wanted - head.length - rest.length
        if (missing < 1) {
            return null
        }
        return [...head, ...new Array<number>(missing).fill(0), ...rest, ...tail]
    }
    return head.length === wanted ? [...head, ...tail] : null
}

function classifyIPv4 (octets: number[]): BindAddressClass {
    if (octets[0] === 127) {
        return 'loopback'
    }
    return octets.every(x => x === 0) ? 'any' : 'other'
}

export function isHostName (text: string): boolean {
    return text.length <= 253 && /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*\.?$/i.test(text)
}

export function classifyBindAddress (address: string): BindAddressClass {
    const value = cleanAddress(address)
    if (!value) {
        return 'invalid'
    }
    if (value === 'localhost') {
        return 'loopback'
    }
    if (value === '*') {
        return 'any'
    }
    const v4 = parseIPv4(value)
    if (v4) {
        return classifyIPv4(v4)
    }
    if (/^[\d.]+$/.test(value)) {
        // Digits and dots that are not an address: "127.1" and friends mean different things to different systems
        return 'invalid'
    }
    if (value.includes(':')) {
        const v6 = parseIPv6(value)
        if (!v6) {
            return 'invalid'
        }
        if (v6.every(x => x === 0)) {
            return 'any'
        }
        if (v6.slice(0, 7).every(x => x === 0) && v6[7] === 1) {
            return 'loopback'
        }
        if (v6.slice(0, 5).every(x => x === 0) && v6[5] === 0xffff) {
            // IPv4-mapped
            return classifyIPv4([v6[6] >> 8, v6[6] & 0xff, v6[7] >> 8, v6[7] & 0xff])
        }
        return 'other'
    }
    // A host name: where it points is not known here, so it is not treated as loopback
    return isHostName(value) ? 'other' : 'invalid'
}

/** A host name or IP literal that can be handed on as a forward target */
export function isValidHost (text: string): boolean {
    const value = cleanAddress(text)
    return !!value && (!!parseIPv4(value) || !!parseIPv6(value) || !value.includes(':') && isHostName(value))
}

/** One spelling per address, so that `LOCALHOST`, `127.0.0.1` and `[::1]` compare as expected */
export function canonicalAddress (address: string): string {
    const value = cleanAddress(address)
    if (value === 'localhost') {
        return '127.0.0.1'
    }
    const v4 = parseIPv4(value)
    if (v4) {
        return v4.join('.')
    }
    const v6 = parseIPv6(value)
    if (v6) {
        return v6.map(x => x.toString(16)).join(':')
    }
    return value.replace(/\.$/, '')
}

/** True when two listeners on these addresses would compete for the same port */
export function addressesOverlap (a: string, b: string): boolean {
    const classA = classifyBindAddress(a)
    const classB = classifyBindAddress(b)
    if (classA === 'invalid' || classB === 'invalid') {
        return false
    }
    if (classA === 'any' || classB === 'any') {
        return true
    }
    return canonicalAddress(a) === canonicalAddress(b)
}

/** `host:port`, with brackets around an IPv6 literal */
export function formatEndpoint (host: string, port: number): string {
    const value = host.trim().replace(/^\[|\]$/g, '')
    return value.includes(':') ? `[${value}]:${port}` : `${value}:${port}`
}
