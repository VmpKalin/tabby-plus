/**
 * The part of Ansible inventories that says where the servers are: hosts, groups, ranges and the
 * connection variables. Passwords (`ansible_password`, `ansible_become_password`…) are never read.
 */
import * as yaml from 'js-yaml'
import { HostEntry, MAX_HOSTS, ParsedHosts, finish, isNetworkPath, isValidHost, isValidUser, parsePort, plainText } from './hosts'

/**
 * How much one file may make the reader do: expanded names, YAML nodes and group memberships.
 * Ranges, YAML aliases and nested groups let a small file ask for far more than its size.
 */
const WORK_BUDGET = 200000
/** Longer than any host name; a range is copied once per expanded name */
const MAX_PATTERN_LENGTH = 255
const MAX_RANGES = 8

// eslint-disable-next-line @typescript-eslint/no-type-alias
type Vars = Record<string, unknown>

interface Group {
    hosts: Set<string>
    children: Set<string>
    vars: Vars
}

const WANTED = /^ansible_(ssh_)?(host|port|user|private_key_file|common_args|extra_args|connection)$/

function pickVars (vars: unknown): Vars {
    const result: Vars = {}
    if (vars && typeof vars === 'object') {
        for (const [key, value] of Object.entries(vars)) {
            if (WANTED.test(key) && (typeof value === 'string' || typeof value === 'number')) {
                result[key] = value
            }
        }
    }
    return result
}

/** web[01:03].example.com → web01…, also [a:c] and [1:9:2]; stops at `limit` names, one past the host limit */
export function expandRange (pattern: string, limit = MAX_HOSTS + 1, ranges = MAX_RANGES): string[] {
    const match = pattern.length > MAX_PATTERN_LENGTH || ranges <= 0 ? null : /\[(\w+):(\w+)(?::(\d+))?\]/.exec(pattern)
    if (!match) {
        return [pattern]
    }
    const [whole, from, to] = match
    const step = Math.max(1, parseInt(match[3] || '1', 10))
    const numeric = /^\d+$/.test(from) && /^\d+$/.test(to)
    if (!numeric && !(/^[a-z]$/i.test(from) && /^[a-z]$/i.test(to))) {
        return [pattern]
    }
    const start = numeric ? parseInt(from, 10) : from.charCodeAt(0)
    const end = numeric ? parseInt(to, 10) : to.charCodeAt(0)
    const result: string[] = []
    for (let i = start; i <= end && result.length < limit; i += step) {
        const value = numeric ? String(i).padStart(from.length, '0') : String.fromCharCode(i)
        result.push(...expandRange(pattern.slice(0, match.index) + value + pattern.slice(match.index + whole.length), limit - result.length, ranges - 1))
    }
    return result
}

class Inventory {
    groups = new Map<string, Group>()
    hostVars = new Map<string, Vars>()
    warnings: string[] = []
    private budget = WORK_BUDGET
    private invalid = 0

    /** False once the file has asked for too much; said once */
    spend (amount = 1): boolean {
        if (this.budget <= 0) {
            return false
        }
        this.budget -= amount
        if (this.budget <= 0) {
            this.warnings.push('The file expands to too much (ranges, YAML aliases or nested groups); the rest was not read')
            return false
        }
        return true
    }

    get exhausted (): boolean {
        return this.budget <= 0
    }

    group (name: string): Group {
        let group = this.groups.get(name)
        if (!group) {
            group = { hosts: new Set(), children: new Set(), vars: {} }
            this.groups.set(name, group)
        }
        return group
    }

    addHost (groupName: string, pattern: string, vars: Vars): void {
        const group = this.group(groupName)
        if (this.exhausted) {
            return
        }
        // Paid for in full before use: a range costs its size even when no name of it is taken
        const names = expandRange(pattern)
        if (!this.spend(names.length)) {
            return
        }
        for (const name of names) {
            if (this.hostVars.size > MAX_HOSTS && !this.hostVars.has(name)) {
                return
            }
            group.hosts.add(name)
            this.hostVars.set(name, { ...this.hostVars.get(name), ...vars })
        }
    }

    resolve (): ParsedHosts {
        const parents = new Map<string, string[]>()
        for (const [name, group] of this.groups) {
            for (const child of group.children) {
                parents.set(child, [...parents.get(child) ?? [], name])
            }
        }
        // Distance from `all`, the longest way; a loop of groups counts as its entrance.
        // Not recursive: a chain of :children can be as long as the file has lines.
        const depths = new Map<string, number>([['all', 0]])
        const depth = (start: string): number => {
            const known = depths.get(start)
            if (known !== undefined) {
                return known
            }
            const stack = [start]
            const open = new Set<string>()
            while (stack.length) {
                const name = stack[stack.length - 1]
                if (depths.has(name)) {
                    stack.pop()
                    continue
                }
                const above = parents.get(name) ?? []
                if (!open.has(name)) {
                    open.add(name)
                    const pending = above.filter(x => !depths.has(x) && !open.has(x))
                    if (pending.length) {
                        for (const parent of pending) {
                            stack.push(parent)
                        }
                        continue
                    }
                }
                depths.set(name, 1 + above.reduce((max, x) => Math.max(max, depths.get(x) ?? 0), 0))
                open.delete(name)
                stack.pop()
            }
            return depths.get(start)!
        }
        const memberships = new Map<string, Set<string>>()
        // Hosts times nested groups; counted apart from reading, so that a file cut short there
        // still gets the groups of what was read
        let left = WORK_BUDGET
        for (const [name, group] of this.groups) {
            for (const host of group.hosts) {
                const set = memberships.get(host) ?? new Set<string>()
                memberships.set(host, set)
                const queue = [name]
                while (queue.length) {
                    const next = queue.pop()!
                    if (!set.has(next) && left > 0) {
                        if (--left === 0) {
                            this.warnings.push('The groups are nested too far; some servers miss the settings of their groups')
                        }
                        set.add(next)
                        for (const parent of parents.get(next) ?? []) {
                            queue.push(parent)
                        }
                    }
                }
            }
        }

        const hosts: HostEntry[] = []
        for (const [name, own] of this.hostVars) {
            // Ansible's order: all, then groups from the outermost in, then the host itself
            const groups = [...memberships.get(name) ?? []].sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))
            const vars: Vars = { ...this.groups.get('all')?.vars }
            for (const group of groups) {
                Object.assign(vars, this.groups.get(group)!.vars)
            }
            Object.assign(vars, own)
            const entry = this.entry(name, vars)
            if (entry) {
                entry.groups = groups.filter(x => x !== 'all' && x !== 'ungrouped').reverse()
                hosts.push(entry)
            }
        }
        if (this.invalid) {
            this.warnings.push(`${this.invalid} ${this.invalid === 1 ? 'entry has' : 'entries have'} no host name or IP address and ${this.invalid === 1 ? 'was' : 'were'} skipped`)
        }
        return finish(hosts, this.warnings)
    }

    private entry (name: string, vars: Vars): HostEntry|null {
        const label = plainText(name)
        const get = (...keys: string[]): string|undefined => {
            for (const key of keys) {
                if (vars[key] !== undefined && vars[key] !== '') {
                    const value = String(vars[key])
                    if (!value.includes('{{')) {
                        return value
                    }
                    this.warnings.push(`${label}: ${key} is a template and was ignored`)
                }
            }
            return undefined
        }
        const connection = get('ansible_connection')
        if (connection && !/^(ssh|smart|paramiko(_ssh)?|ansible\.\S*ssh)$/.test(connection)) {
            if (connection !== 'local') {
                this.warnings.push(`${label}: reached through ${/^[\w.]+$/.test(connection) ? `"${connection}"` : 'another connection type'}, not SSH, skipped`)
            }
            return null
        }
        // "name:port" is allowed in place of ansible_port
        const inline = /^([^:]+):(\d+)$/.exec(name)
        const given = get('ansible_host', 'ansible_ssh_host')
        const entry: HostEntry = {
            name: inline ? inline[1] : name,
            address: given ?? (inline ? inline[1] : name),
            aliases: [],
            groups: [],
        }
        // The same rules as for plain lists: these values end up in the connection
        if (!isValidHost(entry.address)) {
            if (given === undefined) {
                // Not a server's name at all: counted, not repeated
                this.invalid++
            } else {
                this.warnings.push(`${label}: ansible_host is not a host name or an IP address, skipped`)
            }
            return null
        }
        const port = parsePort(get('ansible_port', 'ansible_ssh_port') ?? inline?.[2])
        if (port) {
            entry.port = port
        }
        const user = get('ansible_user', 'ansible_ssh_user')
        if (user) {
            if (!isValidUser(user)) {
                this.warnings.push(`${label}: ansible_user is not a user name, skipped`)
                return null
            }
            entry.user = user
        }
        const key = get('ansible_ssh_private_key_file', 'ansible_private_key_file')
        if (key && isNetworkPath(key)) {
            this.warnings.push(`${label}: a private key on a network path is not used`)
        } else if (key) {
            entry.privateKey = key
        }
        const args = [get('ansible_ssh_common_args'), get('ansible_ssh_extra_args')].filter(x => x).join(' ')
        const jump = /(?:^|\s)(?:-J\s*|-o\s*["']?ProxyJump(?:=|\s+))["']?([^\s"']+)/i.exec(args)
        if (jump && !/^[\w.@:[\]-]+(,[\w.@:[\]-]+)*$/.test(jump[1])) {
            this.warnings.push(`${label}: the ProxyJump in the SSH arguments is not a list of hosts and was ignored`)
        } else if (jump) {
            entry.jump = jump[1]
        } else if (/proxycommand/i.test(args)) {
            this.warnings.push(`${label}: ProxyCommand in the SSH arguments is not read, pick a jump host for the file instead`)
        }
        return entry
    }
}

/** Splits on blanks outside quotes, dropping the quotes and a trailing comment */
function splitWords (line: string): string[] {
    const words: string[] = []
    let word = ''
    let started = false
    let quote = ''
    for (const char of line) {
        if (quote) {
            if (char === quote) {
                quote = ''
            } else {
                word += char
            }
        } else if (char === '"' || char === '\'') {
            quote = char
            started = true
        } else if (/\s/.test(char)) {
            if (started) {
                words.push(word)
            }
            word = ''
            started = false
        } else if (char === '#' && !started) {
            return words
        } else {
            word += char
            started = true
        }
    }
    if (started) {
        words.push(word)
    }
    return words
}

export function parseAnsibleIni (text: string): ParsedHosts {
    const inventory = new Inventory()
    let section = 'ungrouped'
    let kind = 'hosts'
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const line = raw.trim()
        if (!line || /^[#;]/.test(line)) {
            continue
        }
        const header = /^\[([^\]:\s]+)(?::(children|vars|hosts))?\]\s*([#;].*)?$/.exec(line)
        if (header) {
            section = header[1]
            kind = header[2] || 'hosts'
            inventory.group(section)
        } else if (kind === 'children') {
            const child = splitWords(line)[0]
            inventory.group(child)
            inventory.group(section).children.add(child)
        } else if (kind === 'vars') {
            const assignment = /^([\w.-]+)\s*=\s*(.*)$/.exec(line)
            if (assignment) {
                // A comment starts at " #". (Not /\s+#.*$/: that takes quadratic time on a long run of blanks.)
                const comment = assignment[2].search(/\s#/)
                const value = (comment === -1 ? assignment[2] : assignment[2].slice(0, comment).trimEnd()).replace(/^(["'])(.*)\1$/, '$2')
                Object.assign(inventory.group(section).vars, pickVars({ [assignment[1]]: value }))
            }
        } else {
            const [name, ...rest] = splitWords(line)
            const vars: Vars = {}
            for (const word of rest) {
                const equals = word.indexOf('=')
                if (equals > 0) {
                    vars[word.slice(0, equals)] = word.slice(equals + 1)
                }
            }
            inventory.addHost(section, name, pickVars(vars))
        }
    }
    return inventory.resolve()
}

function isMap (value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function parseAnsibleYaml (text: string): ParsedHosts {
    let root: unknown = null
    try {
        // Unknown tags such as !vault would otherwise fail the whole file; their values are dropped
        const ignored = ['scalar', 'sequence', 'mapping'].map(kind => new yaml.Type('!', { kind: kind as any, multi: true, construct: () => null }))
        root = yaml.load(text, { schema: yaml.DEFAULT_SCHEMA.extend(ignored) })
    } catch (error) {
        // The message quotes the file, which may hold secrets: only say where
        const line = error.mark?.line
        return { hosts: [], warnings: [`Not valid YAML${typeof line === 'number' ? ` (line ${line + 1})` : ''}`] }
    }
    const inventory = new Inventory()
    const size = (value: unknown): number => isMap(value) ? Object.keys(value).length : 0
    // A YAML alias (*name) makes the same node appear in many places at no cost to the file's
    // size, so every node is paid for each time it is read
    const visit = (name: string, value: unknown, depth: number): void => {
        const group = inventory.group(name)
        if (!isMap(value) || depth > 32 || !inventory.spend(1 + size(value.vars))) {
            return
        }
        Object.assign(group.vars, pickVars(value.vars))
        if (isMap(value.hosts)) {
            for (const [host, vars] of Object.entries(value.hosts)) {
                if (!inventory.spend(1 + size(vars))) {
                    return
                }
                inventory.addHost(name, host, pickVars(vars))
            }
        }
        if (isMap(value.children)) {
            for (const [child, content] of Object.entries(value.children)) {
                if (inventory.exhausted) {
                    return
                }
                group.children.add(child)
                visit(child, content, depth + 1)
            }
        }
    }
    if (isMap(root)) {
        for (const [name, value] of Object.entries(root)) {
            if (isMap(value) && (isMap(value.hosts) || isMap(value.children) || isMap(value.vars))) {
                visit(name, value, 0)
            }
        }
    }
    return inventory.resolve()
}
