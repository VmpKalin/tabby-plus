/**
 * Transfer speed over a sliding window, so that the number neither jumps with every
 * chunk nor remembers a stall from a minute ago.
 */
export class SpeedMeter {
    private samples: [number, number][] = []
    private windowBytes = 0
    private startedAt: number|null = null

    constructor (private windowMs = 5000) { }

    /** Marks when the transfer began: bytes of the first sample took from then until it arrived */
    start (now: number): void {
        this.startedAt = now
    }

    add (bytes: number, now: number): void {
        this.startedAt ??= now
        if (bytes <= 0) {
            return
        }
        this.samples.push([now, bytes])
        this.windowBytes += bytes
        this.trim(now)
    }

    /** Bytes per second */
    rate (now: number): number {
        this.trim(now)
        if (!this.samples.length || this.startedAt === null) {
            return 0
        }
        // A window shorter than a second would turn one chunk into an absurd rate
        const elapsed = Math.max(1000, Math.min(this.windowMs, now - this.startedAt))
        return this.windowBytes * 1000 / elapsed
    }

    reset (): void {
        this.samples = []
        this.windowBytes = 0
        this.startedAt = null
    }

    private trim (now: number): void {
        let drop = 0
        while (drop < this.samples.length && now - this.samples[drop][0] > this.windowMs) {
            this.windowBytes -= this.samples[drop][1]
            drop++
        }
        if (drop) {
            this.samples.splice(0, drop)
        }
    }
}

/** Seconds left, or null when it cannot be told (no speed yet) */
export function estimateSeconds (remainingBytes: number, bytesPerSecond: number): number|null {
    if (remainingBytes <= 0) {
        return 0
    }
    if (bytesPerSecond <= 0) {
        return null
    }
    return Math.ceil(remainingBytes / bytesPerSecond)
}

export function formatDuration (seconds: number|null): string {
    if (seconds === null || !Number.isFinite(seconds)) {
        return '--:--'
    }
    const s = Math.max(0, Math.round(seconds))
    const pad = (n: number): string => n < 10 ? `0${n}` : String(n)
    const hours = Math.floor(s / 3600)
    const minutes = Math.floor(s % 3600 / 60)
    return hours ? `${hours}:${pad(minutes)}:${pad(s % 60)}` : `${pad(minutes)}:${pad(s % 60)}`
}
