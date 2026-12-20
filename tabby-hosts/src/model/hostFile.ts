/**
 * Reads the server lists people keep in files. Pure: text in, plain data out.
 *
 * SSH client configs are only recognised here; tabby-electron's converter reads them.
 */
import { isIP } from 'net'
import { parseAnsibleIni, parseAnsibleYaml } from './ansible'
import { HostEntry, ParsedHosts, finish, isValidHost, isValidUser, parsePort } from './hosts'

export type HostFileFormat = 'ssh-config'|'ansible-ini'|'ansible-yaml'|'list'

export function detectFormat (path: string, text: string): HostFileFormat {
    if (/\.ya?ml$/i.test(path)) {
        return 'ansible-yaml'
    }
    const lines = text.split(/\r?\n/).map(x => x.trim()).filter(x => x && !/^[#;]/.test(x))
    if (lines.some(x => /^(host|match)(\s+|\s*=\s*)\S/i.test(x)) || lines.length && lines.every(x => /^include\s+\S/i.test(x))) {
        return 'ssh-config'
    }
    if (lines.some(x => /^\[[^\]:\s]+(:(children|vars|hosts))?\]\s*([#;].*)?$/.test(x) || /\sansible_\w+\s*=/.test(x))) {
        return 'ansible-ini'
    }
    if (lines[0] === '---' || lines.some(x => /^(all|hosts|children):\s*$/.test(x))) {
        return 'ansible-yaml'
    }
    return 'list'
}

export interface Address {
    address: string
    user?: string
    port?: number
}

/** `[user@]host[:port]`, `[user@][v6][:port]` or a bare IPv6 address; null if it is none of these */
export function parseAddress (text: string): Address|null {
    let rest = text.replace(/^ssh:\/\//i, '').replace(/\/$/, '')
    const result: Address = { address: '' }
    const at = rest.lastIndexOf('@')
    if (at !== -1) {
        result.user = rest.slice(0, at)
        rest = rest.slice(at + 1)
        if (!isValidUser(result.user)) {
            return null
        }
    }
    let portText: string|undefined = undefined
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(rest)
    if (bracketed) {
        rest = bracketed[1]
        portText = bracketed[2]
        if (isIP(rest) !== 6) {
            return null
        }
    } else if (rest.split(':').length === 2) {
        [rest, portText] = rest.split(':')
    }
    if (portText !== undefined) {
        result.port = parsePort(portText)
        if (!result.port) {
            return null
        }
    }
    if (!isValidHost(rest)) {
        return null
    }
    result.address = rest
    return result
}

/** Addresses of this machine, broadcasts and the 0.0.0.0 of block lists: nothing to log in to */
function isNotAServer (ip: string): boolean {
    return /^(127\.|0\.|255\.255\.255\.255$|22[4-9]\.|23\d\.)/.test(ip) || /^(::1?|fe80:.*|ff..:.*)$/i.test(ip)
}

/**
 * `/etc/hosts` lines (`10.0.0.5 web1 web1.local`) and plain lists, one server per line:
 * an address, a `user@host:port`, with an optional one-word name before or after it.
 *
 * Further words are not read: a list of "host user password" must not put the password on screen
 * or into the list of recent profiles.
 */
export function parseList (text: string): ParsedHosts {
    const hosts: HostEntry[] = []
    const warnings: string[] = []
    let crowded = 0
    text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, index) => {
        const tokens = raw.replace(/(^|\s)#.*$/, '').split(/[\s,;]+/).filter(x => x)
        if (!tokens.length) {
            return
        }
        const parsed = tokens.map(x => parseAddress(x.replace(/%\w+$/, '')))
        // The surest sign of an address wins: an IP, then user@ or :port, then a dotted name
        let at = parsed.findIndex(x => x && isIP(x.address))
        if (at === -1) {
            at = parsed.findIndex(x => x && (x.user !== undefined || x.port !== undefined))
        }
        if (at === -1) {
            at = parsed.findIndex(x => x?.address.includes('.'))
        }
        if (at === -1 && tokens.length === 1) {
            at = 0
        }
        const found = parsed[at]
        if (!found) {
            warnings.push(`Line ${index + 1} has no address, skipped`)
            return
        }
        const others = tokens.filter((_, i) => i !== at)
        const isHostsLine = at === 0 && isIP(found.address) !== 0 && found.user === undefined && found.port === undefined
        if (isHostsLine && isNotAServer(found.address)) {
            return
        }
        if (!isHostsLine && others.length >= 3) {
            crowded++
        }
        hosts.push({
            ...found,
            name: others[0] || found.address,
            // Other names of the server in /etc/hosts; whatever cannot be a host name is not one
            aliases: isHostsLine ? others.slice(1).filter(isValidHost) : [],
            groups: [],
        })
    })
    if (crowded) {
        // Said without the words themselves
        warnings.push(`${crowded} ${crowded === 1 ? 'line has' : 'lines have'} more than a name next to the address; only the first word is used as the name`)
    }
    return finish(hosts, warnings)
}

export function parseHosts (format: Exclude<HostFileFormat, 'ssh-config'>, text: string): ParsedHosts {
    switch (format) {
        case 'ansible-ini': return parseAnsibleIni(text)
        case 'ansible-yaml': return parseAnsibleYaml(text)
        case 'list': return parseList(text)
    }
}
