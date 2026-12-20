/**
 * asciicast v2 (https://docs.asciinema.org/manual/asciicast/v2/): a JSON header line, then
 * one `[seconds since start, code, data]` line per event. Only output ("o"), resize ("r")
 * and marker ("m") events are written; input ("i") is never recorded.
 */

import { CAST_ENV_MARK } from './limits'

export interface CastHeader {
    width: number
    height: number
    /** Start of the recording, milliseconds since the epoch */
    startedAt: number
    title?: string
}

function clampSize (value: number, fallback: number): number {
    return Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), 10000) : fallback
}

function cleanTitle (title: string): string {
    // eslint-disable-next-line no-control-regex
    return title.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').substring(0, 200)
}

export function encodeCastHeader (header: CastHeader): string {
    const result: Record<string, unknown> = {
        version: 2,
        width: clampSize(header.width, 80),
        height: clampSize(header.height, 24),
        timestamp: Math.floor(header.startedAt / 1000),
    }
    if (header.title) {
        result.title = cleanTitle(header.title)
    }
    // Marks the file as one of ours, for retention. `env` is the one place the format has for extra strings.
    result.env = { [CAST_ENV_MARK]: '1' }
    return JSON.stringify(result) + '\n'
}

export function encodeCastEvent (seconds: number, code: 'o'|'r'|'m', data: string): string {
    const time = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1e6) / 1e6 : 0
    // JSON.stringify escapes control characters and lone surrogates, so the line is always valid UTF-8
    return JSON.stringify([time, code, data]) + '\n'
}

/** Encodes the events of one recording. Bytes of a UTF-8 character split between chunks are held back. */
export class CastEncoder {
    private decoder = new TextDecoder('utf-8')
    private lastTime = 0

    constructor (private startedAt: number) { }

    /** Returns the event line, or '' when the chunk only held the start of a character */
    output (data: Uint8Array, now: number): string {
        const text = this.decoder.decode(data, { stream: true })
        return text ? encodeCastEvent(this.time(now), 'o', text) : ''
    }

    resize (columns: number, rows: number, now: number): string {
        return encodeCastEvent(this.time(now), 'r', `${clampSize(columns, 80)}x${clampSize(rows, 24)}`)
    }

    marker (label: string, now: number): string {
        return encodeCastEvent(this.time(now), 'm', label)
    }

    /** Bytes still held back become a replacement character */
    end (now: number): string {
        const text = this.decoder.decode()
        return text ? encodeCastEvent(this.time(now), 'o', text) : ''
    }

    /** Drops held-back bytes, for after output was skipped */
    reset (): void {
        this.decoder = new TextDecoder('utf-8')
    }

    /** For a rotated file, which starts its own clock */
    restart (startedAt: number): void {
        this.startedAt = startedAt
        this.lastTime = 0
    }

    private time (now: number): number {
        // The wall clock can step back; event times must not
        this.lastTime = Math.max(this.lastTime, (now - this.startedAt) / 1000)
        return this.lastTime
    }
}
