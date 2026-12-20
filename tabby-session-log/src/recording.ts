import { LogFile } from './logFile'
import { CastEncoder, encodeCastHeader } from './model/asciicast'
import { TEXT_LOG_PREFIX, shouldRotate } from './model/limits'
import { Redactor } from './model/redact'
import { TextRenderer } from './model/textRenderer'

export type LogFormat = 'text'|'cast'

export interface RecordingOptions {
    format: LogFormat
    directory: string
    baseName: string
    /** Shown in the header of the file; control characters are removed */
    title: string
    columns: number
    rows: number
    /** Plain text only */
    timestamps: boolean
    /** Plain text only */
    redact: boolean
    /** Plain text only */
    redactLineAfterPrompt: boolean
    /** Plain text only */
    pauseInAltScreen: boolean
    maxFileBytes: number
    maxPendingBytes?: number
    flushInterval?: number
    onError: (error: Error) => void
    now?: () => number
}

export const DEFAULT_MAX_PENDING_BYTES = 8 * 1024 * 1024
const NOTE = TEXT_LOG_PREFIX.trim()

function pad (value: number, length = 2): string {
    return String(value).padStart(length, '0')
}

export function formatTimestamp (time: number): string {
    const d = new Date(time)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

function cleanTitle (title: string): string {
    // eslint-disable-next-line no-control-regex
    return title.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').substring(0, 200).trim()
}

/**
 * One recording of one terminal: output bytes in, log file out. It is only ever given what
 * the session printed; there is no way to hand it what was typed.
 */
export class Recording {
    readonly format: LogFormat
    readonly startedAt: number

    private file: LogFile
    private fileBytes = 0
    private part = 1
    private columns: number
    private rows: number
    private stopped = false
    private now: () => number

    private decoder = new TextDecoder('utf-8')
    private renderer: TextRenderer
    private redactor: Redactor|null
    private encoder: CastEncoder

    private constructor (private options: RecordingOptions) {
        this.format = options.format
        this.now = options.now ?? Date.now
        this.startedAt = this.now()
        this.columns = options.columns
        this.rows = options.rows
        this.renderer = new TextRenderer({
            pauseInAltScreen: options.pauseInAltScreen,
            altScreenMarker: `${NOTE} full-screen program: output not recorded until it exits`,
        })
        this.redactor = options.redact ? new Redactor({ lineAfterPrompt: options.redactLineAfterPrompt }) : null
        this.encoder = new CastEncoder(this.startedAt)
    }

    static async start (options: RecordingOptions): Promise<Recording> {
        const recording = new Recording(options)
        const header = recording.header()
        recording.file = await LogFile.open({
            directory: options.directory,
            baseName: options.baseName,
            extension: options.format === 'cast' ? 'cast' : 'log',
            maxPendingBytes: options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES,
            flushInterval: options.flushInterval,
            header,
            dropMarker: bytes => recording.dropMarker(bytes),
            onError: error => {
                recording.stopped = true
                options.onError(error)
            },
        })
        recording.fileBytes = Buffer.byteLength(header)
        return recording
    }

    /** The file being written right now */
    get path (): string { return this.file.path }
    /** All files of this recording */
    get paths (): string[] { return this.file.paths }
    get active (): boolean { return !this.stopped && this.file.active }

    /** Output of the session, exactly as it arrived */
    feed (data: Uint8Array): void {
        if (!this.active || !data.length) {
            return
        }
        if (!this.file.accepts()) {
            // The disk is behind. Skip the work too, and start clean afterwards.
            this.file.drop(data.length)
            this.decoder = new TextDecoder('utf-8')
            this.renderer.reset()
            this.encoder.reset()
            return
        }
        if (this.format === 'cast') {
            this.rotateIfNeeded(data.length)
            this.write(this.encoder.output(data, this.now()))
        } else {
            this.write(this.formatLines(this.renderer.feed(this.decoder.decode(data, { stream: true }))))
        }
    }

    resize (columns: number, rows: number): void {
        if (columns === this.columns && rows === this.rows) {
            return
        }
        this.columns = columns
        this.rows = rows
        if (this.active && this.format === 'cast' && this.file.accepts()) {
            this.write(this.encoder.resize(columns, rows, this.now()))
        }
    }

    async flush (): Promise<void> {
        await this.file.flush()
    }

    async stop (): Promise<void> {
        this.finish()
        await this.file.close()
    }

    /** For when the window is closing, see LogFile.closeSync() */
    stopSync (): void {
        this.finish()
        this.file.closeSync()
    }

    private finish (): void {
        if (this.stopped) {
            return
        }
        if (this.format === 'cast') {
            this.write(this.encoder.end(this.now()))
        } else {
            const lines = this.renderer.feed(this.decoder.decode())
            const last = this.renderer.flush()
            if (last !== null) {
                lines.push(last)
            }
            this.write(this.formatLines(lines) + `${NOTE} stopped ${formatTimestamp(this.now())}\n`)
        }
        this.stopped = true
    }

    private formatLines (lines: string[]): string {
        if (!lines.length) {
            return ''
        }
        const stamp = this.options.timestamps ? `[${formatTimestamp(this.now())}] ` : ''
        let out = ''
        for (const line of lines) {
            const text = this.redactor ? this.redactor.process(line) : line
            if (text !== null) {
                out += stamp + text + '\n'
            }
        }
        return out
    }

    private write (text: string): void {
        if (!text) {
            return
        }
        const data = Buffer.from(text, 'utf8')
        if (this.format === 'text') {
            this.rotateIfNeeded(data.length)
        }
        this.fileBytes += data.length
        this.file.write(data)
    }

    /**
     * Starts the next file when this one is full. For asciicast this has to happen before
     * an event is encoded: a .cast file stands on its own, with a header and a clock from zero.
     */
    private rotateIfNeeded (incoming: number): void {
        if (!shouldRotate(this.fileBytes, incoming, this.options.maxFileBytes)) {
            return
        }
        this.part++
        this.encoder.restart(this.now())
        const header = this.header()
        this.file.rotate(header)
        this.fileBytes = Buffer.byteLength(header)
    }

    private header (): string {
        const now = this.now()
        const title = cleanTitle(this.options.title)
        if (this.format === 'cast') {
            return encodeCastHeader({ width: this.columns, height: this.rows, startedAt: now, title })
        }
        const part = this.part > 1 ? `, part ${this.part}` : ''
        return `${NOTE} ${title || 'terminal'}${part}, started ${formatTimestamp(now)}, output only\n`
    }

    private dropMarker (bytes: number): string {
        const text = `${bytes} bytes of output were not recorded: the disk could not keep up`
        return this.format === 'cast' ? this.encoder.marker(text, this.now()) : `${NOTE} ${text}\n`
    }
}
