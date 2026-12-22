// Pure module (unit-tested): backoff schedule and key handling for the
// "disconnected" state of connectable tabs. No Angular or tabby-* imports.

export interface ReconnectPolicy {
    /** Reconnect automatically after an unexpected disconnect */
    auto: boolean
    /** Delay before the first automatic attempt */
    baseDelayMs: number
    /** Upper bound for the delay between attempts */
    maxDelayMs: number
    /** Give up after this many failed attempts in a row. 0 = never give up */
    maxAttempts: number
    /** 0..1: fraction of each delay that is randomised, so tabs that dropped together do not reconnect together */
    jitter: number
    /** A connection that stayed up this long counts as good again and resets the schedule */
    stableAfterMs: number
}

export const DEFAULT_RECONNECT_POLICY: ReconnectPolicy = {
    auto: false,
    baseDelayMs: 1000,
    maxDelayMs: 60000,
    maxAttempts: 0,
    jitter: 0.2,
    stableAfterMs: 30000,
}

function finiteOr (value: unknown, fallback: number, min: number): number {
    const n = typeof value === 'string' ? parseFloat(value) : value
    return typeof n === 'number' && Number.isFinite(n) && n >= min ? n : fallback
}

/** Builds a valid policy from untrusted config values (seconds in config, ms in code). */
export function normalizeReconnectPolicy (raw: {
    auto?: unknown
    baseDelay?: unknown
    maxDelay?: unknown
    maxAttempts?: unknown
    stableAfter?: unknown
}|null|undefined, auto: boolean): ReconnectPolicy {
    const d = DEFAULT_RECONNECT_POLICY
    const baseDelayMs = finiteOr(raw?.baseDelay, d.baseDelayMs / 1000, 0.1) * 1000
    return {
        auto,
        baseDelayMs,
        maxDelayMs: Math.max(baseDelayMs, finiteOr(raw?.maxDelay, d.maxDelayMs / 1000, 0.1) * 1000),
        maxAttempts: Math.floor(finiteOr(raw?.maxAttempts, d.maxAttempts, 0)),
        jitter: d.jitter,
        stableAfterMs: finiteOr(raw?.stableAfter, d.stableAfterMs / 1000, 0) * 1000,
    }
}

/**
 * Delay before attempt number `attempt` (1-based): base, 2x base, 4x base ... capped at
 * maxDelayMs, then shortened by up to `jitter` of itself. `random` returns [0, 1).
 */
export function backoffDelay (attempt: number, policy: ReconnectPolicy, random: () => number = Math.random): number {
    const exponent = Math.min(Math.max(attempt, 1) - 1, 30)
    const capped = Math.min(policy.baseDelayMs * 2 ** exponent, policy.maxDelayMs)
    const jitter = Math.min(Math.max(policy.jitter, 0), 1)
    return Math.round(capped * (1 - jitter * random()))
}

export interface ReconnectAttempt {
    attempt: number
    delayMs: number
}

/** Counts consecutive failed attempts; the clock and the random source are passed in. */
export class ReconnectBackoff {
    private failedAttempts = 0
    private connectedAt: number|null = null

    get attempts (): number {
        return this.failedAttempts
    }

    onConnected (now: number): void {
        this.connectedAt = now
    }

    /**
     * Call when an established connection ends. A short-lived connection keeps the
     * attempt count, so a server that accepts and immediately drops us is not hammered.
     */
    onDisconnected (now: number, policy: ReconnectPolicy): void {
        if (this.connectedAt !== null && now - this.connectedAt >= policy.stableAfterMs) {
            this.failedAttempts = 0
        }
        this.connectedAt = null
    }

    /** The next automatic attempt, or null when the policy says to give up. */
    next (policy: ReconnectPolicy, random: () => number = Math.random): ReconnectAttempt|null {
        if (policy.maxAttempts > 0 && this.failedAttempts >= policy.maxAttempts) {
            return null
        }
        this.failedAttempts++
        return { attempt: this.failedAttempts, delayMs: backoffDelay(this.failedAttempts, policy, random) }
    }

    reset (): void {
        this.failedAttempts = 0
    }
}

export type DisconnectedKeyAction = 'reconnect'|'cancel'|'close'|'edit'|'local'|'other'|null

/**
 * What a key press means while a tab is disconnected. Only bare keys count: escape
 * sequences (arrow keys, focus reports, mouse) start with ESC but are longer.
 */
export function classifyDisconnectedKey (data: Uint8Array|string): DisconnectedKeyAction {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('latin1')
    if (text === 'r' || text === 'R' || text === '\r' || text === '\n' || text === '\r\n') {
        return 'reconnect'
    }
    if (text === '\x03' || text === '\x1b') {
        return 'cancel'
    }
    if (text === 'q' || text === 'Q' || text === '\x04') {
        return 'close'
    }
    if (text === 'e' || text === 'E') {
        return 'edit'
    }
    if (text === 'l' || text === 'L') {
        return 'local'
    }
    // Any other single key typed by hand: the user is trying to type into a tab that has no session
    if (text.length === 1 && (text >= ' ' || text === '\t' || text === '\x7f')) {
        return 'other'
    }
    return null
}
