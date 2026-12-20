// Pure module (unit-tested): the life of one tunnel and when it may reconnect by itself.

/** `waiting`: the connection failed and another attempt is scheduled */
export type TunnelPhase = 'off'|'connecting'|'on'|'error'|'waiting'

export interface TunnelState {
    phase: TunnelPhase
    /** Why it is in `error` or `waiting` */
    error: string|null
    /** Automatic attempts made since the tunnel was last on (or since it was started) */
    attempt: number
    /** When the next attempt is due (ms since epoch), in `waiting` */
    retryAt: number|null
    /** It has been on since it was started: only then does a failure count as a dropped connection */
    established: boolean
    /** Started by the app at launch rather than by the user */
    auto: boolean
}

export const INITIAL_STATE: TunnelState = Object.freeze({
    phase: 'off', error: null, attempt: 0, retryAt: null, established: false, auto: false,
})

export interface ReconnectPolicy {
    enabled: boolean
    maxAttempts: number
    baseDelayMs: number
    maxDelayMs: number
}

export type TunnelEvent =
    { type: 'start', auto?: boolean } |
    { type: 'connected' } |
    /** Could not start, or was on and went away. `retryable` comes from isRetryableFailure(). */
    { type: 'failed', message: string, retryable: boolean, now: number } |
    /** The retry timer fired */
    { type: 'retry' } |
    { type: 'stop' }

/** Delay before automatic attempt number `attempt` (1-based): base, 2x, 4x ... capped */
export function backoffDelay (attempt: number, policy: Pick<ReconnectPolicy, 'baseDelayMs'|'maxDelayMs'>): number {
    const exponent = Math.min(Math.max(attempt, 1) - 1, 30)
    return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** exponent)
}

function clamp (value: unknown, min: number, max: number, fallback: number): number {
    const number = Number(value)
    return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback
}

/** Reads the `tunnels.reconnect` settings; out-of-range values are pulled into range */
export function normalizeReconnectSettings (raw: unknown): { maxAttempts: number, baseDelayMs: number, maxDelayMs: number } {
    const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
    const maxAttempts = clamp(source.maxAttempts, 1, 20, 5)
    const baseSeconds = clamp(source.baseDelaySeconds, 1, 60, 2)
    const maxSeconds = clamp(source.maxDelaySeconds, baseSeconds, 600, 60)
    return { maxAttempts, baseDelayMs: baseSeconds * 1000, maxDelayMs: maxSeconds * 1000 }
}

/**
 * Failure kinds (tabby-ssh's `SSHErrorKind`) after which trying again by itself can help:
 * the network or the server was not there. Everything else needs the user: a wrong or
 * cancelled password, a rejected or changed host key, a busy port, a bad profile.
 */
const RETRYABLE_KINDS = [
    'dns', 'refused', 'timeout', 'network-unreachable', 'host-unreachable',
    'connection-lost', 'handshake-closed', 'jump-tunnel-failed', 'proxy-failed',
]

/**
 * @param kind tabby-ssh's classification of the error
 * @param stage where it happened; nothing that fails during authentication is retried,
 *   also not a connection that drops there - repeated attempts can lock an account
 */
export function isRetryableFailure (kind: string|null|undefined, stage?: string|null): boolean {
    if (!kind || stage === 'auth' || stage === 'key' || stage === 'agent') {
        return false
    }
    return RETRYABLE_KINDS.includes(kind)
}

export interface TunnelFailure {
    message: string
    retryable: boolean
}

/**
 * The SSH connection ended underneath a tunnel. Always classified here, as tabby-ssh's
 * `connection-lost`: the session only says that it is gone, there is no error to describe.
 */
export function connectionLostFailure (profileName: string): TunnelFailure {
    return {
        message: profileName ? `The SSH connection to ${profileName} was lost.` : 'The SSH connection was lost.',
        retryable: isRetryableFailure('connection-lost'),
    }
}

export function nextTunnelState (state: TunnelState, event: TunnelEvent, policy: ReconnectPolicy): TunnelState {
    switch (event.type) {
        case 'start':
            if (state.phase === 'connecting' || state.phase === 'on') {
                return state
            }
            return { ...INITIAL_STATE, phase: 'connecting', auto: !!event.auto }
        case 'connected':
            if (state.phase !== 'connecting') {
                return state
            }
            return { ...state, phase: 'on', error: null, attempt: 0, retryAt: null, established: true }
        case 'failed': {
            if (state.phase !== 'connecting' && state.phase !== 'on') {
                return state
            }
            // A start the user is watching is not repeated behind their back; a dropped
            // connection and a start at launch are.
            const eligible = policy.enabled && event.retryable && (state.established || state.auto)
            if (eligible && state.attempt < policy.maxAttempts) {
                const attempt = state.attempt + 1
                return { ...state, phase: 'waiting', error: event.message, attempt, retryAt: event.now + backoffDelay(attempt, policy) }
            }
            return { ...state, phase: 'error', error: event.message, retryAt: null }
        }
        case 'retry':
            return state.phase === 'waiting' ? { ...state, phase: 'connecting', retryAt: null } : state
        case 'stop':
            return INITIAL_STATE
    }
}

/** The switch shows "on" for everything but off and a final error */
export function isActive (state: TunnelState): boolean {
    return state.phase === 'connecting' || state.phase === 'on' || state.phase === 'waiting'
}

export function phaseLabel (state: TunnelState, now: number, maxAttempts: number): string {
    switch (state.phase) {
        case 'off': return 'Off'
        case 'connecting': return state.attempt ? `Reconnecting (attempt ${state.attempt} of ${maxAttempts})` : 'Connecting'
        case 'on': return 'On'
        case 'error': return 'Error'
        case 'waiting': {
            const seconds = Math.max(0, Math.ceil(((state.retryAt ?? now) - now) / 1000))
            return `Reconnecting in ${seconds} s (attempt ${state.attempt} of ${maxAttempts})`
        }
    }
}

export function phaseBadgeClass (phase: TunnelPhase): string {
    switch (phase) {
        case 'on': return 'text-bg-success'
        case 'connecting': return 'text-bg-info'
        case 'waiting': return 'text-bg-warning'
        case 'error': return 'text-bg-danger'
        case 'off': return 'text-bg-secondary'
    }
}

const MAX_LOG_LINE = 300

/**
 * A line of connection progress (it can contain a server banner): colour codes and control
 * characters removed, length capped. Shown as plain text only.
 */
export function sanitizeLogLine (line: string): string {
    const plain = line
        .slice(0, MAX_LOG_LINE * 4)
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ')
        .trim()
    return plain.length > MAX_LOG_LINE ? plain.slice(0, MAX_LOG_LINE) + '…' : plain
}

/** Appends to a bounded log, newest last */
export function appendLog (log: string[], line: string, maxLines = 40): string[] {
    const clean = sanitizeLogLine(line)
    if (!clean) {
        return log
    }
    return [...log, clean].slice(-maxLines)
}
