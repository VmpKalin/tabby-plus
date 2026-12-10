// Remembers what was decided about a host key for a short time. Pure module (see knownHosts.test.ts).
//
// Why: a failed connection is attempted a second time by the SSH tab (the "multiplex retry"), and a
// jump host is verified once per attempt. Without this, cancelling a host key prompt would
// immediately raise the same prompt again, where a tired second click could give another answer.
//
// Entries are bound to the exact key, expire quickly and are consumed by the first lookup, so a
// connection the user starts later is always verified from scratch.

export type HostKeyDecision =
    /** "Accept once" */
    'accepted'
    /** the prompt was cancelled */
    |'rejected'
    /** the key was blocked (changed or revoked) and the user has already been shown why */
    |'blocked'

export class HostKeyDecisionCache {
    private entries = new Map<string, { decision: HostKeyDecision, expires: number }>()
    private ttl: number
    private now: () => number

    constructor (ttl = 60000, now: () => number = () => Date.now()) {
        this.ttl = ttl
        this.now = now
    }

    static keyFor (host: string, port: number, keyBlob: Uint8Array): string {
        return `${host.trim().toLowerCase()}\n${port}\n${Buffer.from(keyBlob).toString('base64')}`
    }

    remember (host: string, port: number, keyBlob: Uint8Array, decision: HostKeyDecision): void {
        this.entries.set(HostKeyDecisionCache.keyFor(host, port, keyBlob), { decision, expires: this.now() + this.ttl })
    }

    /** Returns the remembered decision and forgets it */
    take (host: string, port: number, keyBlob: Uint8Array): HostKeyDecision|null {
        const key = HostKeyDecisionCache.keyFor(host, port, keyBlob)
        const entry = this.entries.get(key)
        this.entries.delete(key)
        if (!entry || entry.expires <= this.now()) {
            return null
        }
        return entry.decision
    }
}
