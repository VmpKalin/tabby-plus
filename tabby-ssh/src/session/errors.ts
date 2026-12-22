// Pure module: no Angular or tabby-* imports, so it can be unit-tested with plain type stripping.
//
// Turns the raw error strings that reach the user (Rust enum debug output from the native
// `russh` module, OS error text, Node error codes) into a short message plus a hint.
// The raw text is always kept as `detail`, so no information is hidden.

export type SSHErrorKind =
    'auth-failed'|'auth-cancelled'|'dns'|'refused'|'timeout'|'network-unreachable'|'host-unreachable'|
    'connection-lost'|'handshake-closed'|'algorithm-mismatch'|'host-key-rejected'|
    'key-not-found'|'key-encrypted'|'key-wrong-passphrase'|'key-invalid'|'key-unsupported'|'key-is-public'|
    'agent-unavailable'|'proxy-failed'|'jump-tunnel-failed'|'session-channel-rejected'|
    'forward-connect-failed'|'forward-denied'|'port-in-use'|'port-privileged'|'address-unavailable'|
    'cancelled'|'config'|'unknown'

export type SSHErrorStage =
    'connect'|'auth'|'shell'|'jump-tunnel'|'key'|'agent'|'forward-local'|'forward-remote'|'forward-connection'

export interface SSHErrorContext {
    stage?: SSHErrorStage
    host?: string
    port?: number
    user?: string
    /** Name of the jump host (hop) that failed, when the failure was not on the final target */
    hop?: string
    timeoutSeconds?: number
    /** Auth methods that were actually attempted, in order */
    triedMethods?: string[]
    /** Methods the server said it would still accept */
    serverMethods?: string[]
    bindHost?: string
    bindPort?: number
    keyName?: string
    /** The connection goes through the profile's proxy command */
    proxyCommand?: boolean
    /** How the proxy command ended, when it did so before the connection was made */
    proxyExit?: { code: number|null, signal: string|null, needsUser: boolean }
}

export interface FriendlySSHError {
    kind: SSHErrorKind
    /** Short, complete sentence without trailing period */
    message: string
    hint: string|null
    /** Original error text, or null when the friendly message already is the original */
    detail: string|null
    /** True when simply trying again later can succeed without the user changing anything */
    retryable: boolean
}

export function rawErrorText (error: unknown): string {
    if (error === null || error === undefined) {
        return ''
    }
    if (typeof error === 'string') {
        return error
    }
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message) {
        return message
    }
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    return String(error).replace(/^Error: /, '')
}

function capitalize (s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1)
}

// Keeps host names and acronyms intact: only lowercases an ordinary capitalised first word.
function lowerFirstWord (message: string): string {
    const first = message.split(' ')[0]
    if (/^[A-Z][a-z]+$/.test(first)) {
        return message.charAt(0).toLowerCase() + message.slice(1)
    }
    return message
}

/** An error that already knows what it is and where it happened. */
export class SSHConnectionError extends Error {
    kind?: SSHErrorKind
    context: SSHErrorContext
    cause?: unknown

    constructor (message: string, options: { kind?: SSHErrorKind, context?: SSHErrorContext, cause?: unknown } = {}) {
        super(message)
        this.name = 'SSHConnectionError'
        this.kind = options.kind
        this.context = options.context ?? {}
        this.cause = options.cause
    }
}

/**
 * Attach context to an error on its way up. The innermost hop wins, so a failure
 * two jump hosts deep is reported against the hop that actually failed.
 */
export function tagSSHError (error: unknown, context: SSHErrorContext, kind?: SSHErrorKind): SSHConnectionError {
    if (error instanceof SSHConnectionError) {
        error.context = { ...context, ...error.context }
        error.kind ??= kind
        return error
    }
    return new SSHConnectionError(rawErrorText(error), { kind, context, cause: error })
}

const TRANSIENT_KINDS: SSHErrorKind[] = [
    'dns', 'refused', 'timeout', 'network-unreachable', 'host-unreachable', 'connection-lost', 'handshake-closed',
    'jump-tunnel-failed', 'proxy-failed',
]

export function isTransientSSHError (kind: SSHErrorKind): boolean {
    return TRANSIENT_KINDS.includes(kind)
}

/**
 * A failed connect is retried once without connection sharing only when a shared
 * (already open) connection was actually used for the attempt and the failure is one
 * a stale or saturated shared connection can cause: the server refusing another
 * session channel (MaxSessions) or the shared transport turning out to be dead.
 * Everything else would fail the same way again and only duplicate prompts and errors.
 */
export function shouldRetryWithoutMultiplexing (kind: SSHErrorKind, reusedSharedConnection: boolean): boolean {
    if (!reusedSharedConnection) {
        return false
    }
    return kind === 'session-channel-rejected' || kind === 'connection-lost' || kind === 'unknown'
}

// errno values differ per OS (macOS/BSD, Linux, Winsock), so each condition lists all three
// and the message text is checked first.
const OS_CODES: Record<string, number[]> = {
    refused: [61, 111, 10061],
    timeout: [60, 110, 10060],
    'network-unreachable': [51, 101, 10051, 50, 100, 10050],
    'host-unreachable': [65, 113, 10065, 64, 112, 10064],
    reset: [54, 104, 10054, 32, 53, 103, 10053],
    'in-use': [48, 98, 10048],
    denied: [13, 10013],
    unavailable: [49, 99, 10049],
}

type Condition = 'dns'|'refused'|'timeout'|'network-unreachable'|'host-unreachable'|'reset'|'in-use'|'denied'|'unavailable'|'not-found'

function nodeErrorCode (error: unknown): string|null {
    const code = (error as { code?: unknown }|null|undefined)?.code
    return typeof code === 'string' ? code : null
}

function detectCondition (text: string, code: string|null): Condition|null {
    const byNodeCode: Record<string, Condition> = {
        ENOTFOUND: 'dns', EAI_AGAIN: 'dns', EAI_NONAME: 'dns', EAI_NODATA: 'dns',
        ECONNREFUSED: 'refused', ETIMEDOUT: 'timeout', ESOCKETTIMEDOUT: 'timeout',
        ENETUNREACH: 'network-unreachable', ENETDOWN: 'network-unreachable', EHOSTUNREACH: 'host-unreachable', EHOSTDOWN: 'host-unreachable',
        ECONNRESET: 'reset', EPIPE: 'reset', ECONNABORTED: 'reset',
        EADDRINUSE: 'in-use', EACCES: 'denied', EPERM: 'denied', EADDRNOTAVAIL: 'unavailable', ENOENT: 'not-found',
    }
    if (code && code in byNodeCode) {
        return byNodeCode[code]
    }
    const inText = /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ECONNRESET|EPIPE|EADDRINUSE|EACCES|EADDRNOTAVAIL|ENOENT)\b/.exec(text)
    if (inText) {
        return byNodeCode[inText[1]]
    }

    // Rust std::io::ErrorKind, as printed by `IO(Os { code: 54, kind: ConnectionReset, message: ".." })`
    const rustKind = /\bkind: (\w+)/.exec(text)?.[1]
    const byRustKind: Record<string, Condition> = {
        ConnectionRefused: 'refused', TimedOut: 'timeout', NetworkUnreachable: 'network-unreachable', NetworkDown: 'network-unreachable',
        HostUnreachable: 'host-unreachable', ConnectionReset: 'reset', ConnectionAborted: 'reset', BrokenPipe: 'reset', UnexpectedEof: 'reset',
        NotConnected: 'reset', AddrInUse: 'in-use', PermissionDenied: 'denied', AddrNotAvailable: 'unavailable', NotFound: 'not-found',
    }
    if (rustKind && rustKind in byRustKind) {
        return byRustKind[rustKind]
    }

    const lower = text.toLowerCase()
    if (lower.includes('failed to lookup address') || lower.includes('no such host is known') || lower.includes('name or service not known') ||
        lower.includes('nodename nor servname') || lower.includes('temporary failure in name resolution') || lower.includes('name resolution') ||
        lower.includes('no address associated with hostname') || lower.includes('getaddrinfo')) {
        return 'dns'
    }
    if (lower.includes('connection refused') || lower.includes('actively refused')) {
        return 'refused'
    }
    if (lower.includes('timed out') || lower.includes('did not properly respond after a period of time') || lower.includes('connection timeout')) {
        return 'timeout'
    }
    if (lower.includes('network is unreachable') || lower.includes('unreachable network') || lower.includes('network is down')) {
        return 'network-unreachable'
    }
    if (lower.includes('no route to host') || lower.includes('host is down') || lower.includes('unreachable host') || lower.includes('host is unreachable')) {
        return 'host-unreachable'
    }
    if (lower.includes('connection reset') || lower.includes('forcibly closed') || lower.includes('broken pipe') ||
        lower.includes('connection aborted') || lower.includes('was aborted by the software')) {
        return 'reset'
    }
    if (lower.includes('address already in use') || lower.includes('only one usage of each socket address')) {
        return 'in-use'
    }
    if (lower.includes('permission denied') || lower.includes('access permissions') || lower.includes('access is denied')) {
        return 'denied'
    }
    if (lower.includes('no such file or directory') || lower.includes('cannot find the file') || lower.includes('cannot find the path')) {
        return 'not-found'
    }

    const osCode = /os error (\d+)/.exec(text)?.[1] ?? /\bcode: (\d+)/.exec(text)?.[1]
    if (osCode) {
        const n = parseInt(osCode)
        for (const [condition, codes] of Object.entries(OS_CODES)) {
            if (codes.includes(n)) {
                return condition as Condition
            }
        }
    }
    return null
}

function target (context: SSHErrorContext): string {
    if (!context.host) {
        return 'the server'
    }
    return context.port && context.port !== 22 ? `${context.host}:${context.port}` : context.host
}

function bind (context: SSHErrorContext): string {
    return context.bindPort === undefined ? 'the port' : `port ${context.bindPort}`
}

interface Described { kind: SSHErrorKind, message: string, hint?: string|null }

const ALGO_NAMES: Record<string, string> = {
    Kex: 'key exchange algorithm',
    Key: 'host key algorithm',
    Cipher: 'cipher',
    Mac: 'MAC algorithm',
    Compression: 'compression algorithm',
}

function describeKeyError (text: string, context: SSHErrorContext): Described|null {
    const key = context.keyName ? `private key ${context.keyName}` : 'the private key'
    if (text.includes('KeyIsEncrypted') || text.includes('Ppk(Encrypted)')) {
        return { kind: 'key-encrypted', message: `${capitalize(key)} is protected by a passphrase`, hint: 'Enter the passphrase when asked.' }
    }
    if (text.includes('Ppk(IncorrectMac)')) {
        return {
            kind: 'key-wrong-passphrase',
            message: `Could not unlock ${key}: wrong passphrase or damaged PuTTY key file`,
            hint: 'Check the passphrase. If it is correct, the .ppk file is corrupt: export it again from PuTTYgen.',
        }
    }
    if (/SshKey\(Crypto\)|Keys\(Crypto|^Crypto$/.test(text)) {
        return { kind: 'key-wrong-passphrase', message: `Could not unlock ${key}: wrong passphrase`, hint: 'Check the passphrase and try again.' }
    }
    if (text.includes('Passphrase prompt cancelled')) {
        return { kind: 'cancelled', message: `The passphrase prompt for ${key} was cancelled`, hint: null }
    }
    if (/Unsupported|UnsupportedKeyType|AlgorithmUnknown|UnknownAlgorithm|Ppk\(Unsupported/i.test(text)) {
        return {
            kind: 'key-unsupported',
            message: `${capitalize(key)} uses a key type or file format that is not supported`,
            hint: 'Supported: Ed25519, ECDSA and RSA keys in OpenSSH, PEM (PKCS#1/PKCS#8) or PuTTY .ppk format.',
        }
    }
    if (text.includes('CouldNotReadKey')) {
        return {
            kind: 'key-invalid',
            message: `${capitalize(key)} is not a private key in a supported format`,
            hint: 'Select the private key file (not the .pub file). Supported: OpenSSH, PEM (PKCS#1/PKCS#8) and PuTTY .ppk.',
        }
    }
    if (/^Keys\(|^SshKey\(|Pkcs1\(|Pkcs8\(|Decode\(|Asn1\(|Ppk\(/.test(text)) {
        return {
            kind: 'key-invalid',
            message: `${capitalize(key)} is damaged or incomplete and could not be read`,
            hint: 'Check that the whole key file was copied, including the BEGIN and END lines.',
        }
    }
    return null
}

function describeAuthFailure (context: SSHErrorContext): Described {
    const who = context.user ? `${context.user}@${target(context)}` : target(context)
    const parts: string[] = []
    if (context.triedMethods?.length) {
        parts.push(`Tried: ${context.triedMethods.join(', ')}.`)
    } else {
        parts.push('No usable authentication method was available.')
    }
    if (context.serverMethods?.length) {
        parts.push(`The server accepts: ${context.serverMethods.join(',')}.`)
    }
    parts.push('Check the user name and the password or key.')
    return { kind: 'auth-failed', message: `Authentication failed for ${who}`, hint: parts.join(' ') }
}

// eslint-disable-next-line complexity, max-statements
function describeText (text: string, code: string|null, context: SSHErrorContext): Described {
    const stage = context.stage

    if (stage === 'forward-local') {
        const condition = detectCondition(text, code)
        const address = context.bindHost ? ` on ${context.bindHost}` : ''
        if (condition === 'in-use') {
            return {
                kind: 'port-in-use',
                message: `Local ${bind(context)} is already in use by another program`,
                hint: 'Close the program that uses it, or choose a different local port.',
            }
        }
        if (condition === 'denied') {
            return {
                kind: 'port-privileged',
                message: `Not allowed to listen on local ${bind(context)}${address}`,
                hint: context.bindPort !== undefined && context.bindPort < 1024
                    ? 'Ports below 1024 need administrator rights. Choose a port above 1024.'
                    : 'The operating system or a security policy blocks this port. Choose a different port.',
            }
        }
        if (condition === 'unavailable' || condition === 'dns') {
            return {
                kind: 'address-unavailable',
                message: `The local address ${context.bindHost ?? ''} does not exist on this computer`.replace('  ', ' '),
                hint: 'Use 127.0.0.1 (this computer only) or 0.0.0.0 (all interfaces).',
            }
        }
    }

    if (stage === 'forward-remote' && /RequestDenied|request denied/i.test(text)) {
        return {
            kind: 'forward-denied',
            message: `The server refused to listen on ${context.bindHost ?? ''}:${context.bindPort ?? ''}`.replace(' :', ' port '),
            hint: 'The port may already be in use on the server, be below 1024, or forwarding may be disabled there (AllowTcpForwarding / GatewayPorts).',
        }
    }

    if (text.includes('ChannelOpenFailure') || /channel open fail/i.test(text)) {
        const prohibited = /AdministrativelyProhibited/i.test(text)
        if (stage === 'jump-tunnel') {
            return {
                kind: prohibited ? 'forward-denied' : 'jump-tunnel-failed',
                message: prohibited
                    ? `The jump host does not allow forwarding connections to ${target(context)}`
                    : `The jump host could not connect to ${target(context)}`,
                hint: prohibited
                    ? 'TCP forwarding is disabled on the jump host (AllowTcpForwarding / PermitOpen).'
                    : 'Check the target address and port as seen from the jump host, and that the target is up.',
            }
        }
        if (stage === 'forward-connection') {
            return {
                kind: prohibited ? 'forward-denied' : 'forward-connect-failed',
                message: prohibited
                    ? `The server does not allow forwarding connections to ${target(context)}`
                    : `The server could not connect to ${target(context)}`,
                hint: prohibited ? 'TCP forwarding is disabled on the server (AllowTcpForwarding / PermitOpen).' : 'Check the forward target address and port as seen from the server.',
            }
        }
        return {
            kind: 'session-channel-rejected',
            message: 'The server refused to open another session on this connection',
            hint: 'The server limits sessions per connection (MaxSessions). Close a tab that shares this connection, or turn off "Reuse connection" for this profile.',
        }
    }

    const noCommon = /NoCommonAlgo \{ kind: (\w+), ours: \[(.*?)\], theirs: \[(.*?)\] \}/.exec(text)
    if (/NoCommon(Kex|Key|Cipher|Mac|Compression|Algo)/.test(text)) {
        const what = noCommon ? ALGO_NAMES[noCommon[1]] ?? 'algorithm' : 'algorithm'
        const theirs = noCommon?.[3].replace(/"/g, '') ?? ''
        const ours = noCommon?.[2].replace(/"/g, '') ?? ''
        return {
            kind: 'algorithm-mismatch',
            message: `No common ${what} with ${target(context)}`,
            hint: `Enable one of the server's algorithms in the profile's "Ciphers" settings.` +
                (theirs ? ` Server offers: ${theirs}.` : '') + (noCommon ? ` Enabled here: ${ours || 'none'}.` : ''),
        }
    }

    if (text === 'UnknownKey' || text.includes('Host key rejected') || text.includes('host key was rejected')) {
        return {
            kind: 'host-key-rejected',
            // One line only: the host key dialog has already explained why.
            message: `Host key of ${target(context)} was not accepted — connection aborted`,
            hint: null,
        }
    }

    if (stage === 'key' || /^Keys\(|^SshKey\(|KeyIsEncrypted|Ppk\(/.test(text)) {
        const keyError = describeKeyError(text, context)
        if (keyError) {
            return keyError
        }
    }

    if (text === 'Authentication rejected' || /^auth(entication)? (rejected|failed)/i.test(text)) {
        return describeAuthFailure(context)
    }

    if (text === 'ProxyServerUnreachable' || /^Proxy[A-Z]/.test(text)) {
        return {
            kind: 'proxy-failed',
            message: 'Could not connect through the proxy server',
            hint: 'Check the proxy address and port in the profile, and that the proxy is running.',
        }
    }

    const condition = detectCondition(text, code)

    if (stage === 'agent') {
        return {
            kind: 'agent-unavailable',
            message: 'Could not use the SSH agent',
            hint: condition === 'not-found' || condition === 'refused'
                ? 'No SSH agent is running at the configured address. Start the agent (Windows: the "OpenSSH Authentication Agent" service or Pageant) or choose another authentication method.'
                : 'Check that the SSH agent is running and has your key loaded.',
        }
    }

    if (stage === 'key' && condition === 'not-found') {
        return {
            kind: 'key-not-found',
            message: `Private key file ${context.keyName ?? ''} was not found`.replace('  ', ' '),
            hint: 'Check the key path in the profile.',
        }
    }
    if (stage === 'key' && condition === 'denied') {
        return {
            kind: 'key-not-found',
            message: `Private key file ${context.keyName ?? ''} could not be opened: access denied`.replace('  ', ' '),
            hint: 'Check the permissions of the key file.',
        }
    }

    switch (condition) {
        case 'dns':
            return {
                kind: 'dns',
                message: `Could not find host ${context.host ?? ''}`.trimEnd(),
                hint: 'The name could not be resolved. Check the spelling, your network connection and VPN.',
            }
        case 'refused':
            return {
                kind: 'refused',
                message: `Connection refused by ${target(context)}`,
                hint: `Nothing is listening on port ${context.port ?? 22} there, or a firewall rejects it. Check the port and that the SSH server is running.`,
            }
        case 'timeout':
            return {
                kind: 'timeout',
                message: context.timeoutSeconds
                    ? `Connection to ${target(context)} timed out after ${context.timeoutSeconds} s`
                    : `Connection to ${target(context)} timed out`,
                hint: 'The host did not answer. It may be down, or a firewall silently drops the connection. Check the address, port and your network/VPN.',
            }
        case 'network-unreachable':
            return {
                kind: 'network-unreachable',
                message: `Network unreachable while connecting to ${target(context)}`,
                hint: 'This computer has no route to that network. Check your network connection and VPN.',
            }
        case 'host-unreachable':
            return {
                kind: 'host-unreachable',
                message: `Host ${target(context)} is unreachable`,
                hint: 'There is no route to the host. Check the address, your network connection and VPN.',
            }
        case 'reset':
            return {
                kind: 'connection-lost',
                message: stage === 'auth'
                    ? `${capitalize(target(context))} closed the connection during authentication`
                    : `The connection to ${target(context)} was reset`,
                hint: stage === 'auth'
                    ? 'This usually means too many failed attempts. Select the right key or method in the profile.'
                    : 'The server or a device in between closed the connection. Check that this is an SSH port and that you are not blocked (fail2ban, MaxStartups).',
            }
        case 'not-found':
            if (context.stage === 'connect') {
                return {
                    kind: 'proxy-failed',
                    message: 'The proxy command could not be started: program not found',
                    hint: 'Check the proxy command in the profile.',
                }
            }
            break
        default:
    }

    if (text === 'Disconnect' || text === 'Disconnected' || /^Disconnect(ed)?\b/.test(text) || text === 'HUP') {
        return {
            kind: 'handshake-closed',
            message: `${capitalize(target(context))} closed the connection before the SSH handshake completed`,
            hint: 'Check that an SSH server listens on this port, and that no proxy or firewall cuts the connection.',
        }
    }
    if (text === 'SendError' || text.includes('SendError') || text.includes('channel closed') || text === 'RecvError') {
        return {
            kind: 'connection-lost',
            message: stage === 'auth'
                ? `${capitalize(target(context))} closed the connection during authentication`
                : `The connection to ${target(context)} was lost`,
            hint: stage === 'auth'
                ? 'This usually means too many failed attempts. Select the right key or method in the profile.'
                : null,
        }
    }
    if (text.includes('shell operators')) {
        return { kind: 'config', message: text, hint: 'Wrap the command in a shell, for example: sh -c "…" (Windows: cmd /c "…").' }
    }
    if (/jump host .* not found/.test(text)) {
        return { kind: 'config', message: text, hint: 'Edit the profile and select an existing jump host.' }
    }

    return { kind: 'unknown', message: text || 'Unknown error' }
}

function describeTyped (forcedKind: SSHErrorKind|undefined, raw: string, code: string|null, context: SSHErrorContext): Described {
    if (forcedKind === 'auth-failed') {
        return describeAuthFailure(context)
    }
    if (forcedKind === 'auth-cancelled') {
        return { kind: 'auth-cancelled', message: `Authentication for ${target(context)} was cancelled`, hint: null }
    }
    if (forcedKind === 'host-key-rejected') {
        const result = describeText('UnknownKey', null, context)
        if (raw && raw !== 'UnknownKey') {
            // The host key check explained itself (e.g. "host key changed"): that text is the message.
            result.message = raw
        }
        return result
    }
    if (forcedKind === 'connection-lost' && context.stage === 'auth') {
        return describeText('SendError', null, context)
    }
    if (forcedKind === 'timeout') {
        return describeText('Connection timeout', null, context)
    }
    const result = describeText(raw, code, context)
    if (forcedKind && result.kind === 'unknown') {
        result.kind = forcedKind
    }
    return result
}

/** Map any error that can reach the user to a friendly message. Never throws. */
export function describeSSHError (error: unknown, extraContext: SSHErrorContext = {}): FriendlySSHError {
    const typed = error instanceof SSHConnectionError ? error : null
    const context: SSHErrorContext = { ...extraContext, ...typed?.context }
    const forcedKind = typed?.kind
    const source: unknown = typed?.cause ?? error
    const raw = rawErrorText(source) || rawErrorText(error)
    const result = describeTyped(forcedKind, raw, nodeErrorCode(source), context)

    let message = result.message
    let hint = result.hint ?? null
    if (context.proxyCommand && context.stage === 'connect') {
        const exit = context.proxyExit
        if (exit) {
            const how = exit.code === null ? `was stopped by ${exit.signal ?? 'a signal'}` : `ended with code ${exit.code}`
            result.message = `The proxy command ${how} before ${target(context)} answered`
            // Trying again by itself cannot help when the login of the proxy command is refused
            result.kind = exit.needsUser ? 'config' : 'proxy-failed'
            hint = exit.needsUser
                ? 'The proxy command could not log in. It cannot ask for a passphrase or a password here: add its key to the agent (ssh-add) and press R. If its host key is new or changed, run the command in a terminal once.'
                : 'Its own messages, if any, are shown above. Run the proxy command in a terminal to check it.'
            message = result.message
        } else if (result.kind === 'timeout') {
            hint = 'The proxy command is running, but no SSH server answered through it. Check the address, and that the proxy host can reach it.'
        }
    }
    if (context.hop) {
        message = `Jump host "${context.hop}": ${lowerFirstWord(message)}`
    }
    // A typed error without a cause carries our own wording, not something worth repeating as detail.
    const synthetic = error instanceof SSHConnectionError && error.cause === undefined && forcedKind !== undefined
    const detail = !synthetic && raw && raw !== result.message && !message.includes(raw) ? raw : null
    return {
        kind: result.kind,
        message,
        hint,
        detail,
        retryable: isTransientSSHError(result.kind),
    }
}

/** One line: friendly message, hint, and the raw detail in parentheses. */
export function formatSSHError (friendly: FriendlySSHError): string {
    let line = friendly.message
    if (!/[.!?]$/.test(line)) {
        line += '.'
    }
    if (friendly.hint) {
        line += ' ' + friendly.hint
    }
    if (friendly.detail) {
        line += ` (${friendly.detail})`
    }
    return line
}
