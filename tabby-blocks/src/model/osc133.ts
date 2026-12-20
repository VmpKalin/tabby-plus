/**
 * State machine for the FinalTerm / OSC 133 shell integration marks:
 *
 *   OSC 133 ; A ST          prompt starts
 *   OSC 133 ; B ST          prompt ends, the command line starts
 *   OSC 133 ; C ST          the command line was accepted, its output starts
 *   OSC 133 ; D [; exit] ST the command finished
 *
 * Everything here comes from whatever runs in the terminal, so nothing is trusted: marks may
 * be missing, repeated, out of order or carry garbage. The machine only ever follows one
 * block per terminal - the latest one.
 */

/** Longest mark payload that is looked at; the rest is cut off */
export const MAX_MARK_LENGTH = 8192
/** Longest command line taken from a `cmdline_url=` option */
export const MAX_COMMAND_LINE_LENGTH = 4096

export type MarkKind = 'A'|'B'|'C'|'D'

export interface ParsedMark {
    kind: MarkKind
    /** `D` only: the exit status, null if there was none or it wasn't a number */
    exitCode: number|null
    /** `A` only: a continuation or right-hand prompt (kitty's `k=s`), not the start of a new prompt */
    secondary: boolean
    /** `C` only: the command line as reported by the shell (`cmdline_url=`, fish 4 and kitty's scripts) */
    commandLine: string|null
}

/** Exit statuses are small integers; Windows ones go up to 32 bits */
const EXIT_CODE = /^-?\d{1,10}$/

function decodeCommandLine (encoded: string): string|null {
    try {
        return decodeURIComponent(encoded).substring(0, MAX_COMMAND_LINE_LENGTH)
    } catch {
        return null
    }
}

/**
 * Parses the payload of an OSC 133 sequence (what follows `133;`).
 * Returns null for anything that isn't one of the four marks.
 */
export function parseMark (data: string): ParsedMark|null {
    if (typeof data !== 'string' || !data.length) {
        return null
    }
    if (data.length > MAX_MARK_LENGTH) {
        data = data.substring(0, MAX_MARK_LENGTH)
    }
    const kind = data[0]
    if (kind !== 'A' && kind !== 'B' && kind !== 'C' && kind !== 'D' || data.length > 1 && data[1] !== ';') {
        return null
    }
    const options = data.length > 2 ? data.substring(2).split(';') : []
    const mark: ParsedMark = { kind, exitCode: null, secondary: false, commandLine: null }

    if (kind === 'A') {
        // k=i (or no k) is the initial prompt; s, c and r are secondary, continuation and right prompts
        const promptKind = options.find(x => x.startsWith('k='))
        mark.secondary = promptKind !== undefined && promptKind !== 'k=i'
    } else if (kind === 'C') {
        const commandLine = options.find(x => x.startsWith('cmdline_url='))
        if (commandLine !== undefined) {
            mark.commandLine = decodeCommandLine(commandLine.substring('cmdline_url='.length))
        }
    } else if (kind === 'D') {
        const first = (options[0] ?? '').trim()
        if (EXIT_CODE.test(first)) {
            mark.exitCode = parseInt(first, 10)
        }
    }
    return mark
}

export type BlockState = 'prompt'|'input'|'running'|'done'

export interface BlockRecord {
    id: number
    state: BlockState
    /** null while unknown: still running, no status reported, or ended without a `D` */
    exitCode: number|null
    startedAt: number|null
    endedAt: number|null
    /** True if the end was reported by a `D` mark, false if it was inferred from the next prompt */
    explicitEnd: boolean
    /** Command line reported by the shell itself, if any */
    commandLine: string|null
}

export type BlockEffectType =
    /** The block's prompt starts at the cursor. `fresh` is false if the same block was prompted again */
    'prompt'
    /** The block's command line starts at the cursor */
    | 'input'
    /** The command line ends and the output starts at the cursor */
    | 'running'
    /** The output ends at the cursor */
    | 'finished'

export interface BlockEffect {
    type: BlockEffectType
    block: BlockRecord
    fresh?: boolean
}

export class Osc133Machine {
    /** The block the marks are currently about */
    current: BlockRecord|null = null
    /** Whether any valid mark was seen since the last reset() */
    detected = false
    private nextId = 1
    /** Cursor position at the C mark of the running block */
    private runningAt: string|undefined

    /**
     * Feeds one mark and says what it means for the terminal.
     * @param now     current time in milliseconds
     * @param cursor  where the cursor is, in any form that changes when it moves. Used to tell a
     *                C that is sent twice for one command (fish 4 with the snippet on top) from
     *                the C of the next command.
     */
    feed (mark: ParsedMark, now: number, cursor?: string): BlockEffect[] {
        this.detected = true
        const effects: BlockEffect[] = []
        const current = this.current

        if (mark.kind === 'A') {
            if (mark.secondary) {
                return effects
            }
            if (current && (current.state === 'prompt' || current.state === 'input')) {
                // Empty line, Ctrl-C or a redrawn prompt: still the same block
                current.state = 'prompt'
                effects.push({ type: 'prompt', block: current, fresh: false })
                return effects
            }
            if (current?.state === 'running') {
                // No D: a nested shell took over, or the integration lost the end of the command
                this.finish(current, null, false, now, effects)
            }
            this.start(effects)
        } else if (mark.kind === 'B') {
            if (current?.state === 'running') {
                return effects
            }
            const block = !current || current.state === 'done' ? this.start(effects) : current
            block.state = 'input'
            effects.push({ type: 'input', block })
        } else if (mark.kind === 'C') {
            if (current?.state === 'running') {
                if (cursor !== undefined && cursor === this.runningAt) {
                    return effects
                }
                // The shell lost its prompt hooks (the start-up file was loaded again) and only
                // says when commands start: the one that was running is over
                this.finish(current, null, false, now, effects)
            }
            const block = !current || current.state !== 'prompt' && current.state !== 'input' ? this.start(effects) : current
            block.state = 'running'
            block.startedAt = now
            block.commandLine = mark.commandLine
            this.runningAt = cursor
            effects.push({ type: 'running', block })
        } else if (current?.state === 'running') {
            this.finish(current, mark.exitCode, true, now, effects)
        }
        // A D in any other state is the shell reporting on a prompt that ran nothing

        return effects
    }

    /** Forgets the current block, e.g. when the session behind the terminal is replaced */
    reset (): void {
        this.current = null
        this.detected = false
    }

    private start (effects: BlockEffect[]): BlockRecord {
        const block: BlockRecord = {
            id: this.nextId++,
            state: 'prompt',
            exitCode: null,
            startedAt: null,
            endedAt: null,
            explicitEnd: false,
            commandLine: null,
        }
        this.current = block
        effects.push({ type: 'prompt', block, fresh: true })
        return block
    }

    private finish (block: BlockRecord, exitCode: number|null, explicit: boolean, now: number, effects: BlockEffect[]): void {
        block.state = 'done'
        block.exitCode = exitCode
        block.explicitEnd = explicit
        // The clock may have been set back while the command ran
        block.endedAt = Math.max(now, block.startedAt ?? now)
        effects.push({ type: 'finished', block })
    }
}

/** Milliseconds the block ran for, null if it didn't run or hasn't ended */
export function blockDuration (block: Pick<BlockRecord, 'startedAt'|'endedAt'>): number|null {
    if (block.startedAt === null || block.endedAt === null) {
        return null
    }
    return Math.max(0, block.endedAt - block.startedAt)
}
