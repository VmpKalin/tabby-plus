// At most one event per key per interval. Pure module.

export class RateLimiter {
    private last = new Map<string, number>()

    /**
     * @param now milliseconds; anything monotonic
     * @returns whether the event may happen, in which case it is counted
     */
    allow (key: string, intervalMs: number, now: number): boolean {
        const last = this.last.get(key)
        if (last !== undefined && now - last < intervalMs && now >= last) {
            return false
        }
        this.last.set(key, now)
        return true
    }

    /** Forgets keys that are no longer in use, so the map cannot grow with deleted triggers */
    retain (keys: Iterable<string>): void {
        const keep = new Set(keys)
        for (const key of [...this.last.keys()]) {
            if (!keep.has(key)) {
                this.last.delete(key)
            }
        }
    }

    clear (): void {
        this.last.clear()
    }
}
