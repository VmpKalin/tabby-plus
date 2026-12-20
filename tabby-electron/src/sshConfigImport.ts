// Converts OpenSSH client configuration (~/.ssh/config) into Tabby SSH profiles.
//
// Pure module: no Angular / tabby / electron imports and no direct file access - files come in
// through callbacks - so the conversion is unit-tested in tabby-electron/test/sshConfigImport.test.ts.
//
// Only the *parser* of the `ssh-config` package is used. Its `compute()` is deliberately not:
// it runs `Match exec` commands through a shell and `nslookup` for CanonicalizeHostName, cannot
// apply an `Include` inside a `Host` block conditionally, and treats `?` as "zero or one" character.
import * as crypto from 'crypto'
import * as nodePath from 'path'
import { parse } from 'ssh-config'

/** Bump whenever the output for an unchanged config can differ, so that cached results are dropped */
export const SSH_CONFIG_CONVERTER_VERSION = 2

export const SSH_CONFIG_PROFILE_GROUP = 'Imported from .ssh/config'
export const SSH_CONFIG_ID_PREFIX = 'openssh-config:'
export const SSH_CONFIG_NAME_SUFFIX = ' (.ssh/config)'

// OpenSSH's own limit for nested Include
const MAX_INCLUDE_DEPTH = 16
// A config that includes the same files over and over through globs must not hang the app
const MAX_INCLUDED_FILES = 2000
// The same for a file that is not the user's own configuration (see SSHConfigReadOptions.restricted)
const MAX_RESTRICTED_INCLUDED_FILES = 200
const MAX_RESTRICTED_INCLUDE_MATCHES = 100
const MAX_RESTRICTED_TOTAL_LENGTH = 16 * 1024 * 1024
const MAX_WARNED_HOSTS = 10

export interface SSHConfigReadOptions {
    /**
     * For a configuration that came from somewhere else (a file added in the Servers panel), which
     * must only say where servers are. Nothing in it may start a program, forward the agent, X11
     * or ports, or reach out to the network while it is read:
     * `ProxyCommand`, `ForwardAgent`, `ForwardX11` and `Local/Remote/DynamicForward` are dropped and
     * reported; `Include` takes no `**`, braces, network paths or wildcards in more than two
     * folders, and at most 100 files per pattern; `IdentityFile` takes no network path.
     */
    restricted?: boolean
}

/** `\\server\share` or `//server/share`: opening one makes Windows log in to that server */
export function isNetworkPath (value: string): boolean {
    return /^[\\/]{2}/.test(value)
}

/** Why a restricted configuration may not include this pattern; null if it may */
export function restrictedIncludeProblem (pattern: string): string|null {
    if (isNetworkPath(pattern)) {
        return 'a network path'
    }
    if (pattern.includes('**') || /[{}]/.test(pattern) || /[?*+@!]\(/.test(pattern)) {
        return 'a pattern with ** or braces'
    }
    if (pattern.split(/[\\/]/).filter(x => /[*?[]/.test(x)).length > 2) {
        return 'wildcards in more than two folders'
    }
    return null
}

/** Names from a file are shown in warnings: no control or invisible formatting characters */
function plainText (value: string): string {
    return value.replace(/[\p{Cc}\p{Cf}]/gu, '')
}

export interface ImportedForwardedPort {
    type: 'Local'|'Remote'|'Dynamic'
    host: string
    port: number
    targetAddress: string
    targetPort: number
    description: string
}

export interface ImportedSSHProfileOptions {
    host: string
    port?: number
    user?: string
    x11?: boolean
    agentForward?: boolean
    keepaliveInterval?: number
    keepaliveCountMax?: number
    readyTimeout?: number
    privateKeys?: string[]
    proxyCommand?: string
    jumpHost?: string
    forwardedPorts?: ImportedForwardedPort[]
}

export interface ImportedSSHProfile {
    id: string
    name: string
    type: 'ssh'
    group: string
    options: ImportedSSHProfileOptions
}

export interface SSHConfigEnvironment {
    /** user's home directory (`os.homedir()`; never taken from $HOME, which Windows does not set) */
    homeDir: string
    /** `process.platform`; decides how paths are joined */
    platform: string
    /** local user name, for the %u token */
    localUser?: string
    /** file content, or null if it does not exist / is not a readable file */
    readFile: (path: string) => string|null
    /** expands an Include pattern (absolute path with shell wildcards) to existing files */
    expandGlob: (pattern: string) => string[]
}

export interface SSHConfigImportResult {
    profiles: ImportedSSHProfile[]
    /** every file that was read or looked for, for change detection */
    files: string[]
    /** things that were skipped, in plain words */
    warnings: string[]
}

type RawValue = string|{ val: string, separator?: string, quoted?: boolean }[]

interface Entry {
    /** pattern lists that must all match the host alias; an Include nested in Host blocks stacks them */
    conditions: string[][]
    param: string
    value: RawValue
}

interface AliasCandidate {
    alias: string
    conditions: string[][]
}

const REPEATABLE = new Set(['identityfile', 'certificatefile', 'localforward', 'remoteforward', 'dynamicforward'])

export function sshConfigProfileId (name: string): string {
    return SSH_CONFIG_ID_PREFIX + crypto.createHash('sha256').update(name, 'utf8').digest('hex')
}

/** `*` = any run of characters, `?` = exactly one */
export function matchHostPattern (pattern: string, text: string): boolean {
    let p = 0
    let t = 0
    let starP = -1
    let starT = 0
    while (t < text.length) {
        if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
            p++
            t++
        } else if (p < pattern.length && pattern[p] === '*') {
            starP = p++
            starT = t
        } else if (starP !== -1) {
            p = starP + 1
            t = ++starT
        } else {
            return false
        }
    }
    while (p < pattern.length && pattern[p] === '*') {
        p++
    }
    return p === pattern.length
}

/** ssh_config(5) PATTERNS: a matching negated pattern vetoes the whole list */
export function matchHostPatternList (patterns: string[], host: string): boolean {
    let matched = false
    for (const pattern of patterns) {
        if (pattern.startsWith('!')) {
            if (matchHostPattern(pattern.slice(1), host)) {
                return false
            }
        } else if (matchHostPattern(pattern, host)) {
            matched = true
        }
    }
    return matched
}

function valueList (value: RawValue): string[] {
    return typeof value === 'string' ? [value] : value.map(x => x.val)
}

function valueString (value: RawValue): string {
    if (typeof value === 'string') {
        return value
    }
    // Multi-word values (ProxyCommand) come back split; put the quotes back where they were
    return value.map(x => x.quoted ? `"${x.val.replace(/"/g, '\\"')}"` : x.val).join(' ')
}

function pathModule (platform: string): nodePath.PlatformPath {
    return platform === 'win32' ? nodePath.win32 : nodePath.posix
}

function expandHome (value: string, env: SSHConfigEnvironment): string {
    const path = pathModule(env.platform)
    if (value === '~') {
        return env.homeDir
    }
    if (value.startsWith('~/') || env.platform === 'win32' && value.startsWith('~\\')) {
        return path.join(env.homeDir, value.slice(2))
    }
    return value
}

/**
 * ssh_config(5): "Files without absolute paths are assumed to be in ~/.ssh if included in a user
 * configuration file"
 */
export function resolveIncludePath (value: string, env: SSHConfigEnvironment): string {
    const path = pathModule(env.platform)
    const expanded = expandHome(value, env)
    if (path.isAbsolute(expanded)) {
        return expanded
    }
    return path.join(env.homeDir, '.ssh', expanded)
}

function expandTokens (value: string, tokens: Record<string, string|undefined>): string {
    return value.replace(/%(.)/g, (whole, token: string) => {
        if (token === '%') {
            return '%'
        }
        return tokens[token] ?? whole
    })
}

interface Endpoint { host: string, port: number }

function parsePort (value: string): number|null {
    if (!/^\d{1,5}$/.test(value)) {
        return null
    }
    const port = parseInt(value, 10)
    return port >= 1 && port <= 65535 ? port : null
}

/** `port`, `host:port`, `[ipv6]:port`, `host/port`, `*:port`, `:port` */
function parseEndpoint (spec: string, defaultHost: string|null): Endpoint|null {
    let host: string|null = defaultHost
    let portText = spec
    if (spec.startsWith('[')) {
        const close = spec.indexOf(']')
        if (close === -1 || spec[close + 1] !== ':' && spec[close + 1] !== '/') {
            return null
        }
        host = spec.slice(1, close)
        portText = spec.slice(close + 2)
    } else if (!/^\d+$/.test(spec)) {
        // "addr/port" exists so that IPv6 addresses can be written without brackets
        const slash = spec.lastIndexOf('/')
        const separator = slash !== -1 && /^\d+$/.test(spec.slice(slash + 1)) ? slash : spec.lastIndexOf(':')
        if (separator === -1) {
            return null
        }
        host = spec.slice(0, separator)
        portText = spec.slice(separator + 1)
    }
    const port = parsePort(portText)
    if (port === null || host === null) {
        return null
    }
    return { host, port }
}

/** Parses the argument of LocalForward / RemoteForward / DynamicForward; null if it cannot be represented */
export function parseForward (type: 'Local'|'Remote'|'Dynamic', spec: string): ImportedForwardedPort|null {
    const parts = spec.trim().split(/\s+/).map(x => x.replace(/^"(.*)"$/, '$1'))
    if (!parts[0] || parts.length !== (type === 'Dynamic' ? 1 : 2)) {
        // also: RemoteForward with a single argument (remote SOCKS proxy), which Tabby cannot do
        return null
    }
    const listen = parseEndpoint(parts[0], '127.0.0.1')
    if (!listen) {
        return null
    }
    // An empty address or "*" means all interfaces
    const host = listen.host === '' || listen.host === '*' ? '0.0.0.0' : listen.host
    if (type === 'Dynamic') {
        return { type, host, port: listen.port, targetAddress: '', targetPort: 22, description: spec }
    }
    const target = parseEndpoint(parts[1], null)
    if (!target?.host) {
        return null
    }
    return { type, host, port: listen.port, targetAddress: target.host, targetPort: target.port, description: spec }
}

export interface JumpHop { user?: string, host: string, port?: number }

/** Parses a ProxyJump value. Returns [] for `none`, null if a hop is malformed. */
export function parseProxyJump (value: string): JumpHop[]|null {
    const trimmed = value.trim()
    if (!trimmed || trimmed.toLowerCase() === 'none') {
        return []
    }
    const hops: JumpHop[] = []
    for (let spec of trimmed.split(',')) {
        spec = spec.trim().replace(/^ssh:\/\//i, '').replace(/\/$/, '')
        const hop: JumpHop = { host: '' }
        const at = spec.lastIndexOf('@')
        if (at !== -1) {
            hop.user = spec.slice(0, at)
            spec = spec.slice(at + 1)
        }
        if (spec.startsWith('[')) {
            const endpoint = spec.endsWith(']') ? { host: spec.slice(1, -1), port: undefined } : parseEndpoint(spec, null)
            if (!endpoint) {
                return null
            }
            hop.host = endpoint.host
            hop.port = endpoint.port
        } else if (spec.split(':').length === 2) {
            const port = parsePort(spec.split(':')[1])
            if (port === null) {
                return null
            }
            hop.host = spec.split(':')[0]
            hop.port = port
        } else {
            // no port, or a bare IPv6 address
            hop.host = spec
        }
        if (!hop.host || hop.user === '') {
            return null
        }
        hops.push(hop)
    }
    return hops
}

function formatHop (hop: JumpHop): string {
    const host = hop.host.includes(':') ? `[${hop.host}]` : hop.host
    return `${hop.user ? hop.user + '@' : ''}${host}${hop.port ? ':' + hop.port : ''}`
}

class ConfigReader {
    entries: Entry[] = []
    aliases: AliasCandidate[] = []
    files: string[] = []
    warnings: string[] = []
    private includedFiles = 0
    private totalLength = 0
    private hash = crypto.createHash('sha256')

    constructor (private env: SSHConfigEnvironment, public readonly restricted = false) {
        this.hash.update(JSON.stringify([SSH_CONFIG_CONVERTER_VERSION, env.homeDir, env.platform, env.localUser ?? null, restricted]))
    }

    /** Identifies everything the result depends on: converter version, environment, file contents */
    get signature (): string {
        return this.hash.copy().digest('hex')
    }

    readFile (file: string, conditions: string[][], chain: string[]): void {
        if (!this.files.includes(file)) {
            this.files.push(file)
        }
        if (chain.includes(file)) {
            this.warnings.push(`Include cycle: ${file} includes itself, skipped`)
            return
        }
        if (chain.length > MAX_INCLUDE_DEPTH || ++this.includedFiles > (this.restricted ? MAX_RESTRICTED_INCLUDED_FILES : MAX_INCLUDED_FILES)) {
            this.warnings.push(`Too many nested Include directives, ${file} skipped`)
            return
        }
        const text = this.env.readFile(file)
        this.hash.update(JSON.stringify([file, text]))
        if (text === null) {
            return
        }
        if (this.restricted) {
            this.totalLength += text.length
            if (this.totalLength > MAX_RESTRICTED_TOTAL_LENGTH) {
                this.warnings.push(`The included files are too large together, ${file} skipped`)
                return
            }
        }
        // eslint-disable-next-line @typescript-eslint/init-declarations
        let lines: any[]
        try {
            lines = parse(text)
        } catch {
            // The parser's message can quote the file: only say which file
            this.warnings.push(`Could not parse ${file}`)
            return
        }
        this.readLines(lines, conditions, [...chain, file])
    }

    private readLines (lines: any[], conditions: string[][], chain: string[]): void {
        for (const line of lines) {
            // 1 = LineType.DIRECTIVE (comments and blank lines carry nothing)
            if (line.type !== 1 || typeof line.param !== 'string') {
                continue
            }
            // Keywords are case-insensitive
            const param = line.param.toLowerCase()
            if (param === 'include') {
                for (const value of valueList(line.value)) {
                    const pattern = resolveIncludePath(value, this.env)
                    const problem = this.restricted ? restrictedIncludeProblem(pattern) : null
                    if (problem) {
                        this.warnings.push(`An Include with ${problem} is not read from added files`)
                        continue
                    }
                    let matches = [...this.env.expandGlob(pattern)].sort()
                    if (this.restricted && matches.length > MAX_RESTRICTED_INCLUDE_MATCHES) {
                        this.warnings.push(`An Include matches ${matches.length} files, only the first ${MAX_RESTRICTED_INCLUDE_MATCHES} are read`)
                        matches = matches.slice(0, MAX_RESTRICTED_INCLUDE_MATCHES)
                    }
                    this.hash.update(JSON.stringify([pattern, matches]))
                    if (!matches.length && !this.files.includes(pattern) && !/[*?[]/.test(pattern)) {
                        // watch for the file to appear later
                        this.files.push(pattern)
                    }
                    for (const file of matches) {
                        this.readFile(file, conditions, chain)
                    }
                }
            } else if (param === 'host') {
                const patterns = valueList(line.value).filter(x => x)
                for (const pattern of patterns) {
                    if (!pattern.startsWith('!') && !/[*?]/.test(pattern)) {
                        this.aliases.push({ alias: pattern, conditions })
                    }
                }
                this.readLines(line.config ?? [], [...conditions, patterns], chain)
            } else if (param === 'match') {
                const criteria = Object.keys(line.criteria ?? {}).map(x => x.toLowerCase())
                if (criteria.length === 1 && criteria[0] === 'all') {
                    this.readLines(line.config ?? [], conditions, chain)
                } else if (criteria.length === 1 && criteria[0] === 'originalhost') {
                    const patterns = valueList(Object.values<RawValue>(line.criteria)[0]).flatMap(x => x.split(','))
                    this.readLines(line.config ?? [], [...conditions, patterns], chain)
                } else {
                    // Needs facts only known while connecting (resolved host, exec, user...). The block
                    // is skipped as a whole; the parser has already put its directives under it, so
                    // they cannot leak into the surrounding or following blocks.
                    this.warnings.push(`"Match ${valueString(line.value)}" is not supported and was skipped`)
                }
            } else {
                this.entries.push({ conditions, param, value: line.value })
            }
        }
    }

    /** First obtained value wins, except for the directives that accumulate */
    compute (host: string): Map<string, RawValue[]> {
        const result = new Map<string, RawValue[]>()
        for (const entry of this.entries) {
            if (!entry.conditions.every(patterns => matchHostPatternList(patterns, host))) {
                continue
            }
            const existing = result.get(entry.param)
            if (!existing) {
                result.set(entry.param, [entry.value])
            } else if (REPEATABLE.has(entry.param)) {
                existing.push(entry.value)
            }
        }
        return result
    }
}

interface BuildOverrides {
    user?: string
    port?: number
    /** jump host forced by the position in a ProxyJump chain; replaces the hop's own proxy settings */
    jumpId?: string
}

class ProfileBuilder {
    profiles = new Map<string, ImportedSSHProfile>()
    /** restricted configuration: directive → hosts it was dropped for */
    private dropped = new Map<string, Set<string>>()
    private building = new Set<string>()

    constructor (private reader: ConfigReader, private env: SSHConfigEnvironment) { }

    ensure (id: string, name: string, host: string, overrides: BuildOverrides): void {
        if (this.profiles.has(id) || this.building.has(id)) {
            return
        }
        this.building.add(id)
        const profile = this.build(id, name, host, overrides)
        this.building.delete(id)
        this.profiles.set(id, profile)
    }

    private build (id: string, name: string, alias: string, overrides: BuildOverrides): ImportedSSHProfile {
        const computed = this.reader.compute(alias)
        const first = (param: string): string|undefined => {
            const values = computed.get(param)
            return values ? valueString(values[0]) : undefined
        }
        const warn = (message: string) => this.reader.warnings.push(`${alias}: ${message}`)
        const restricted = this.reader.restricted
        const drop = (directive: string) => {
            const hosts = this.dropped.get(directive) ?? new Set<string>()
            this.dropped.set(directive, hosts.add(alias))
        }

        // OpenSSH defaults HostName to the alias; %h in HostName is the alias itself
        const host = expandTokens(first('hostname') ?? alias, { h: alias, n: alias })
        const options: ImportedSSHProfileOptions = { host }

        const user = overrides.user ?? first('user')
        if (user) {
            options.user = user
        }
        const portText = first('port')
        if (overrides.port) {
            options.port = overrides.port
        } else if (portText !== undefined) {
            const port = parsePort(portText)
            if (port === null) {
                warn(`invalid Port "${portText}"`)
            } else {
                options.port = port
            }
        }

        const yesNo = (param: string): boolean|undefined => {
            const value = first(param)?.toLowerCase()
            return value === 'yes' ? true : value === 'no' ? false : undefined
        }
        if (restricted) {
            // Left at Tabby's defaults (both off); "no" needs no mention
            for (const [param, directive] of [['forwardx11', 'ForwardX11'], ['forwardagent', 'ForwardAgent']]) {
                const value = first(param)?.toLowerCase()
                if (value !== undefined && value !== 'no') {
                    drop(directive)
                }
            }
        } else {
            const x11 = yesNo('forwardx11')
            if (x11 !== undefined) {
                options.x11 = x11
            }
            const agentForward = yesNo('forwardagent')
            if (agentForward !== undefined) {
                options.agentForward = agentForward
            }
        }

        const seconds = (param: string): number|undefined => {
            const value = first(param)
            return value !== undefined && /^\d+$/.test(value) ? parseInt(value, 10) : undefined
        }
        // seconds in ssh_config, milliseconds in Tabby
        const keepaliveInterval = seconds('serveraliveinterval')
        if (keepaliveInterval !== undefined) {
            options.keepaliveInterval = keepaliveInterval * 1000
        }
        const readyTimeout = seconds('connecttimeout')
        if (readyTimeout !== undefined) {
            options.readyTimeout = readyTimeout * 1000
        }
        const keepaliveCountMax = seconds('serveralivecountmax')
        if (keepaliveCountMax !== undefined) {
            options.keepaliveCountMax = keepaliveCountMax
        }

        const tokens = {
            h: host,
            n: alias,
            p: String(options.port ?? 22),
            r: options.user ?? this.env.localUser,
            u: this.env.localUser,
            d: this.env.homeDir,
        }

        const identityFiles = (computed.get('identityfile') ?? [])
            .map(x => valueString(x).replace(/^"(.*)"$/, '$1'))
            .filter(x => x && x.toLowerCase() !== 'none')
            .map(x => expandHome(expandTokens(x, tokens), this.env))
            .filter(x => {
                if (restricted && isNetworkPath(x)) {
                    drop('IdentityFile on a network path')
                    return false
                }
                return true
            })
        if (identityFiles.length) {
            options.privateKeys = [...new Set(identityFiles)]
        }

        const forwards: ImportedForwardedPort[] = []
        for (const [param, type] of [['localforward', 'Local'], ['remoteforward', 'Remote'], ['dynamicforward', 'Dynamic']] as const) {
            for (const value of computed.get(param) ?? []) {
                if (restricted) {
                    drop(`${type}Forward`)
                    continue
                }
                const forward = parseForward(type, valueString(value))
                if (forward) {
                    forwards.push(forward)
                } else {
                    warn(`unsupported ${type}Forward "${valueString(value)}" skipped`)
                }
            }
        }
        if (forwards.length) {
            options.forwardedPorts = forwards
        }

        if (overrides.jumpId) {
            options.jumpHost = overrides.jumpId
        } else {
            // Whichever of ProxyJump / ProxyCommand comes first in the configuration wins
            const proxyParam = [...computed.keys()].find(x => x === 'proxyjump' || x === 'proxycommand')
            const proxyValue = proxyParam ? first(proxyParam)! : ''
            if (proxyParam === 'proxycommand' && proxyValue.toLowerCase() !== 'none') {
                if (restricted) {
                    // It would be run as a local program when the server is opened
                    drop('ProxyCommand')
                } else {
                    options.proxyCommand = expandTokens(proxyValue, tokens)
                }
            } else if (proxyParam === 'proxyjump') {
                const hops = parseProxyJump(proxyValue)
                if (hops === null) {
                    warn(`invalid ProxyJump "${proxyValue}" ignored`)
                } else if (hops.length) {
                    options.jumpHost = this.resolveJumpChain(hops)
                }
            }
        }

        return { id, name, type: 'ssh', group: SSH_CONFIG_PROFILE_GROUP, options }
    }

    /**
     * Makes sure there is a profile for every hop and returns the id of the last one, which is
     * what the destination has to jump through.
     *
     * As with `ssh -J a,b`: the first hop is reached using its own configuration, every later hop
     * is reached through the previous one, whatever its own ProxyJump says.
     */
    private resolveJumpChain (hops: JumpHop[]): string {
        let previousId = ''
        hops.forEach((hop, index) => {
            const isPlainAlias = index === 0 && !hop.user && !hop.port
            const chain = hops.slice(0, index + 1).map(formatHop).join(',')
            // A plain alias keeps the id it has always had, so it is the same profile as its
            // own Host entry; everything else gets an id derived from the chain so far
            const id = isPlainAlias ? sshConfigProfileId(hop.host) : sshConfigProfileId(`proxyjump:${chain}`)
            const name = isPlainAlias ? hop.host + SSH_CONFIG_NAME_SUFFIX : `${chain} (.ssh/config jump)`
            this.ensure(id, name, hop.host, isPlainAlias ? {} : {
                user: hop.user,
                port: hop.port,
                jumpId: index === 0 ? undefined : previousId,
            })
            previousId = id
        })
        return previousId
    }

    /** One warning per dropped directive, naming the hosts; the values are not repeated */
    reportDropped (): void {
        for (const [directive, hosts] of this.dropped) {
            const names = [...hosts].sort().map(plainText)
            const more = names.length > MAX_WARNED_HOSTS ? ` and ${names.length - MAX_WARNED_HOSTS} more` : ''
            this.reader.warnings.push(`${directive} is not read from added files: ${names.slice(0, MAX_WARNED_HOSTS).join(', ')}${more}`)
        }
    }

    /** A profile that is its own jump host (directly or through others) would recurse forever on connect */
    breakJumpCycles (): void {
        for (const profile of this.profiles.values()) {
            const seen = new Set<string>([profile.id])
            let next = profile.options.jumpHost
            while (next) {
                if (seen.has(next)) {
                    this.reader.warnings.push(`${profile.name}: ProxyJump loop, jump host removed`)
                    delete profile.options.jumpHost
                    break
                }
                seen.add(next)
                next = this.profiles.get(next)?.options.jumpHost
            }
        }
    }
}

export interface ParsedSSHConfigFiles {
    /** changes whenever the converted profiles could change */
    signature: string
    /** every file that was read or looked for */
    files: string[]
    warnings: string[]
    /** @hidden */
    reader: unknown
}

/** Step 1: reads `configPath` and everything it includes */
export function readSSHConfig (configPath: string, env: SSHConfigEnvironment, options: SSHConfigReadOptions = {}): ParsedSSHConfigFiles {
    const reader = new ConfigReader(env, !!options.restricted)
    reader.readFile(configPath, [], [])
    return { signature: reader.signature, files: reader.files, warnings: reader.warnings, reader }
}

/**
 * Step 2: one profile per host alias (every non-wildcard, non-negated pattern of every `Host`
 * line), plus the profiles needed for ProxyJump hops that have no alias of their own.
 *
 * Ids depend only on the alias (or on the jump chain), so importing again yields the same ids.
 */
export function convertSSHConfig (parsed: ParsedSSHConfigFiles, env: SSHConfigEnvironment): ImportedSSHProfile[] {
    const reader = parsed.reader as ConfigReader
    const builder = new ProfileBuilder(reader, env)
    const aliases = new Set<string>()
    for (const candidate of reader.aliases) {
        // An alias declared in a file that is only included for other hosts never takes effect
        if (candidate.conditions.every(patterns => matchHostPatternList(patterns, candidate.alias))) {
            aliases.add(candidate.alias)
        }
    }
    for (const alias of [...aliases].sort()) {
        builder.ensure(sshConfigProfileId(alias), alias + SSH_CONFIG_NAME_SUFFIX, alias, {})
    }
    builder.breakJumpCycles()
    builder.reportDropped()

    const isAliasProfile = (p: ImportedSSHProfile) => p.name.endsWith(SSH_CONFIG_NAME_SUFFIX) ? 0 : 1
    return [...builder.profiles.values()].sort((a, b) =>
        isAliasProfile(a) - isAliasProfile(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    )
}

export function importSSHConfig (configPath: string, env: SSHConfigEnvironment, options: SSHConfigReadOptions = {}): SSHConfigImportResult {
    const parsed = readSSHConfig(configPath, env, options)
    const profiles = convertSSHConfig(parsed, env)
    return { profiles, files: parsed.files, warnings: parsed.warnings }
}
