import { Observable, Subject } from 'rxjs'
import { XTermFrontend } from 'tabby-terminal'

import { blockAtLine, jumpTarget, readRange } from './model/buffer'
import { MAX_COMMAND_LENGTH, formatDuration, plainCommand } from './model/format'
import { BlockEffect, BlockRecord, Osc133Machine, blockDuration, parseMark } from './model/osc133'

/* eslint-disable @typescript-eslint/no-type-alias */
// xterm's own types, by way of the frontend that tabby-terminal exports
type XTerm = XTermFrontend['xterm']
type Marker = ReturnType<XTerm['registerMarker']>
type Decoration = NonNullable<ReturnType<XTerm['registerDecoration']>>
/* eslint-enable @typescript-eslint/no-type-alias */

/** Rows of a command line that are read from the screen */
const MAX_COMMAND_LINES = 50
/** Limits for "Copy output" */
const MAX_OUTPUT_LINES = 100000
const MAX_OUTPUT_CHARS = 8 * 1024 * 1024

export type BlockStatus = 'idle'|'running'|'success'|'failure'|'unknown'

/** Fixed colours: a decoration must not depend on what the program in the terminal made of the palette */
const STATUS_COLORS: Record<BlockStatus, string> = {
    idle: '#7f8c98',
    running: '#d29922',
    success: '#3fb950',
    failure: '#f85149',
    unknown: '#7f8c98',
}

export interface BlockViewSettings {
    gutterMarks: boolean
    rulerMarks: 'off'|'failures'|'all'
    showDuration: boolean
    /** Seconds a command must have run for its duration to be shown */
    durationThreshold: number
    maxBlocks: number
}

interface Anchor {
    marker: Marker
    column: number
}

interface Offset {
    rows: number
    column: number
}

/** A block that still has its prompt line in the buffer */
export interface TrackedBlock {
    record: BlockRecord
    prompt: Marker
    /** Start of the command line. Only kept until the command is read, when it starts to run. */
    input: Anchor|null
    /**
     * Start and end of the output, in rows below the prompt line. The prompt marker is the only
     * one a block keeps: every marker costs time on each line that leaves the scrollback.
     */
    output: Offset|null
    end: Offset|null
    /**
     * The command line as it was on screen: one line of plain text. This is what "copy" gives,
     * so it is never taken from what a mark claims. Kept in memory only - never logged or saved.
     */
    command: string
    decorations: Decoration[]
    removed: boolean
}

export interface FinishedBlock {
    record: BlockRecord
    command: string
}

export interface CopyResult {
    text: string
    truncated: boolean
}

export function blockStatus (record: BlockRecord): BlockStatus {
    if (record.state === 'running') {
        return 'running'
    }
    if (record.state !== 'done') {
        return 'idle'
    }
    if (record.exitCode === null) {
        return 'unknown'
    }
    return record.exitCode === 0 ? 'success' : 'failure'
}

/**
 * Follows the OSC 133 marks of one terminal: keeps a buffer marker per block, draws the
 * gutter marks and answers the navigation and copy actions.
 */
export class BlockTracker {
    readonly machine = new Osc133Machine()
    blocks: TrackedBlock[] = []
    get finished$ (): Observable<FinishedBlock> { return this.finished }

    private finished = new Subject<FinishedBlock>()
    private selectedId: number|null = null
    /** Command line of the block that is running, also when it has no place in the buffer (alternate screen) */
    private runningCommand = ''
    private oscHandler: { dispose: () => void }|null
    private disposed = false

    constructor (
        private xterm: XTerm,
        private settings: () => BlockViewSettings,
    ) {
        this.oscHandler = xterm.parser.registerOscHandler(133, data => {
            try {
                this.onMark(data)
            } catch (error) {
                // The payload itself is never logged: it is whatever the program sent
                console.warn('Command blocks: could not handle a mark:', error instanceof Error ? error.message : 'error')
            }
            // Not claimed: other handlers may want the mark too
            return false
        })
    }

    get detected (): boolean {
        return this.machine.detected
    }

    /** Whether there is anything the actions can work on - also after the session was replaced */
    get usable (): boolean {
        return this.machine.detected || this.blocks.length > 0
    }

    dispose (): void {
        if (this.disposed) {
            return
        }
        this.disposed = true
        this.oscHandler?.dispose()
        this.oscHandler = null
        for (const block of [...this.blocks]) {
            this.remove(block)
        }
        this.finished.complete()
    }

    /** The session was replaced: whatever was running is gone */
    resetSession (): void {
        const current = this.machine.current
        this.machine.reset()
        this.runningCommand = ''
        if (current) {
            const block = this.find(current.id)
            if (block && current.state !== 'done') {
                current.state = 'done'
                current.endedAt = current.startedAt
                this.redraw(block)
            }
        }
    }

    /** Applies changed settings to what is on screen */
    refresh (): void {
        this.enforceLimit()
        for (const block of this.blocks) {
            this.redraw(block)
        }
    }

    // Actions

    /** Scrolls to the previous or next command and selects it. Returns false if there is none. */
    jump (direction: 'previous'|'next'): boolean {
        const targets = this.ranBlocks()
        const buffer = this.xterm.buffer.active
        const selected = this.selectedBlock()
        let from = buffer.viewportY
        if (selected) {
            from = selected.prompt.line
        } else if (buffer.viewportY >= buffer.baseY) {
            // At the bottom: "previous" is the latest command, also if it is on screen
            from = direction === 'previous' ? Infinity : buffer.baseY + buffer.cursorY
        }
        const index = jumpTarget(targets.map(x => x.prompt.line), from, direction)
        if (index === -1) {
            if (direction === 'next' && selected) {
                this.select(null)
                this.xterm.scrollToBottom()
                return true
            }
            return false
        }
        this.select(targets[index])
        this.xterm.scrollToLine(targets[index].prompt.line)
        return true
    }

    /** Output of the latest command, running or finished */
    lastOutput (): CopyResult|null {
        const blocks = this.ranBlocks()
        return blocks.length ? this.outputOf(blocks[blocks.length - 1]) : null
    }

    /** Output of the selected block, or of the one at the top of the viewport */
    targetOutput (): CopyResult|null {
        const block = this.targetBlock()
        return block ? this.outputOf(block) : null
    }

    /** Command line of the selected block, or of the one at the top of the viewport */
    targetCommand (): string|null {
        return this.targetBlock()?.command ?? null
    }

    /** Selects the text of the block - prompt, command and output - in the terminal */
    selectTargetText (): boolean {
        const block = this.targetBlock()
        if (!block) {
            return false
        }
        const end = this.outputEnd(block)
        const lastLine = end.column > 0 ? end.line : end.line - 1
        this.select(block)
        this.xterm.selectLines(block.prompt.line, Math.max(block.prompt.line, lastLine))
        return true
    }

    // Marks

    private onMark (data: string): void {
        if (this.disposed) {
            return
        }
        const mark = parseMark(data)
        if (!mark) {
            return
        }
        // On the alternate screen (tmux, full-screen programs) lines don't stay put, so blocks
        // get no place in the buffer there - they are still timed and reported
        const placed = this.xterm.buffer.active.type !== 'alternate'
        const buffer = this.xterm.buffer.active
        const cursor = `${buffer.type}:${buffer.baseY + buffer.cursorY}:${buffer.cursorX}`
        for (const effect of this.machine.feed(mark, Date.now(), cursor)) {
            this.apply(effect, placed)
        }
    }

    private apply (effect: BlockEffect, placed: boolean): void {
        const record = effect.block
        let block = this.find(record.id)

        if (effect.type === 'prompt') {
            if (!placed) {
                return
            }
            if (!block) {
                block = this.add(record)
            } else if (block.prompt.line !== this.cursorLine()) {
                this.moveTo(block)
            }
            block.input = this.disposeAnchor(block.input)
            this.redraw(block)
            return
        }

        // xterm.clear() and a cleared scrollback dispose every marker, which removes the block
        // the machine is still in the middle of: it gets a new place where the cursor is now
        if (effect.type === 'input') {
            if (placed) {
                block ??= this.add(record)
                this.disposeAnchor(block.input)
                block.input = this.anchor()
            }
            return
        }

        if (effect.type === 'running') {
            if (placed) {
                block ??= this.add(record)
            }
            if (this.selectedId !== null) {
                this.select(null)
            }
            const typed = block && placed ? plainCommand(this.readCommand(block)) : ''
            // What the shell says the command was is only ever shown in a notification
            this.runningCommand = typed || plainCommand(record.commandLine)
            if (block) {
                block.command = typed
                block.input = this.disposeAnchor(block.input)
                block.output = placed ? this.offset(block) : null
                block.end = null
                this.redraw(block)
            }
            return
        }

        if (block) {
            block.input = this.disposeAnchor(block.input)
            block.end = placed && block.output ? this.offset(block) : null
            this.redraw(block)
        }
        this.finished.next({ record, command: this.runningCommand })
        this.runningCommand = ''
    }

    private cursorLine (): number {
        const buffer = this.xterm.buffer.active
        return buffer.baseY + buffer.cursorY
    }

    private anchor (): Anchor {
        return { marker: this.xterm.registerMarker(0), column: this.xterm.buffer.active.cursorX }
    }

    /** The cursor position relative to the block's prompt line */
    private offset (block: TrackedBlock): Offset|null {
        if (block.prompt.line < 0) {
            return null
        }
        return { rows: Math.max(0, this.cursorLine() - block.prompt.line), column: this.xterm.buffer.active.cursorX }
    }

    private disposeAnchor (anchor: Anchor|null): null {
        anchor?.marker.dispose()
        return null
    }

    private add (record: BlockRecord): TrackedBlock {
        const block: TrackedBlock = {
            record,
            prompt: this.xterm.registerMarker(0),
            input: null,
            output: null,
            end: null,
            command: '',
            decorations: [],
            removed: false,
        }
        this.watchPrompt(block)
        this.blocks.push(block)
        this.enforceLimit()
        return block
    }

    /** The prompt was drawn again somewhere else (empty line, Ctrl-C, cleared screen) */
    private moveTo (block: TrackedBlock): void {
        const old = block.prompt
        block.prompt = this.xterm.registerMarker(0)
        this.watchPrompt(block)
        old.dispose()
    }

    /** xterm disposes a marker when its line leaves the scrollback or the buffer is cleared */
    private watchPrompt (block: TrackedBlock): void {
        const marker = block.prompt
        marker.onDispose(() => {
            if (block.prompt === marker) {
                this.remove(block)
            }
        })
    }

    private enforceLimit (): void {
        const limit = this.settings().maxBlocks
        while (this.blocks.length > limit) {
            this.remove(this.blocks[0])
        }
    }

    private remove (block: TrackedBlock): void {
        if (block.removed) {
            return
        }
        block.removed = true
        this.blocks = this.blocks.filter(x => x !== block)
        if (this.selectedId === block.record.id) {
            this.selectedId = null
        }
        this.clearDecorations(block)
        block.command = ''
        this.disposeAnchor(block.input)
        block.prompt.dispose()
    }

    private find (id: number): TrackedBlock|undefined {
        // The block that marks are about is the latest one, so look from the end
        for (let i = this.blocks.length - 1; i >= 0; i--) {
            if (this.blocks[i].record.id === id) {
                return this.blocks[i]
            }
        }
        return undefined
    }

    // Reading

    /** Blocks that ran a command and still have their place in the buffer, top to bottom */
    private ranBlocks (): TrackedBlock[] {
        return this.blocks
            .filter(x => x.output && x.prompt.line >= 0)
            .sort((a, b) => a.prompt.line - b.prompt.line)
    }

    private selectedBlock (): TrackedBlock|null {
        if (this.selectedId === null) {
            return null
        }
        const block = this.find(this.selectedId)
        return block && block.prompt.line >= 0 ? block : null
    }

    private targetBlock (): TrackedBlock|null {
        const selected = this.selectedBlock()
        if (selected?.output) {
            return selected
        }
        const blocks = this.ranBlocks()
        const index = blockAtLine(blocks.map(x => x.prompt.line), this.xterm.buffer.active.viewportY)
        return index === -1 ? null : blocks[index]
    }

    private readCommand (block: TrackedBlock): string {
        if (!block.input || block.input.marker.line < 0) {
            return ''
        }
        const buffer = this.xterm.buffer.active
        return readRange(
            buffer,
            { line: block.input.marker.line, column: block.input.column },
            { line: this.cursorLine(), column: buffer.cursorX },
            MAX_COMMAND_LINES,
            MAX_COMMAND_LENGTH,
        ).text
    }

    private outputEnd (block: TrackedBlock): { line: number, column: number } {
        if (block.end && block.prompt.line >= 0) {
            return { line: block.prompt.line + block.end.rows, column: block.end.column }
        }
        const buffer = this.xterm.buffer.normal
        const later = this.ranBlocks().find(x => x.prompt.line > block.prompt.line)
        if (block.record.state === 'done' && later) {
            return { line: later.prompt.line, column: 0 }
        }
        return { line: buffer.baseY + buffer.cursorY, column: buffer.cursorX }
    }

    private outputOf (block: TrackedBlock): CopyResult|null {
        if (!block.output || block.prompt.line < 0) {
            return null
        }
        return readRange(
            this.xterm.buffer.normal,
            { line: block.prompt.line + block.output.rows, column: block.output.column },
            this.outputEnd(block),
            MAX_OUTPUT_LINES,
            MAX_OUTPUT_CHARS,
        )
    }

    // Drawing

    private select (block: TrackedBlock|null): void {
        const previous = this.selectedBlock()
        this.selectedId = block?.record.id ?? null
        if (previous && previous !== block) {
            this.redraw(previous)
        }
        if (block) {
            this.redraw(block)
        }
    }

    private clearDecorations (block: TrackedBlock): void {
        for (const decoration of block.decorations) {
            decoration.dispose()
        }
        block.decorations = []
    }

    /**
     * Decorations are overlays positioned by xterm over the prompt line: they take no cell,
     * so the text doesn't move, and they ignore the mouse, so selecting works through them.
     */
    private redraw (block: TrackedBlock): void {
        this.clearDecorations(block)
        if (block.removed || block.prompt.isDisposed) {
            return
        }
        const settings = this.settings()
        const status = blockStatus(block.record)
        const selected = this.selectedId === block.record.id
        const inRuler = settings.rulerMarks === 'all' && status !== 'idle' || settings.rulerMarks === 'failures' && status === 'failure'

        if (settings.gutterMarks || inRuler) {
            const mark = this.xterm.registerDecoration({
                marker: block.prompt,
                x: 0,
                width: 1,
                layer: 'top',
                ...inRuler ? { overviewRulerOptions: { color: STATUS_COLORS[status], position: 'left' as const } } : {},
            })
            if (mark) {
                block.decorations.push(mark)
                mark.onRender(element => {
                    element.classList.add('tabby-blocks-mark')
                    element.classList.toggle('tabby-blocks-hidden', !settings.gutterMarks)
                    element.classList.toggle('tabby-blocks-selected', selected)
                    element.style.borderLeftColor = STATUS_COLORS[status]
                    element.dataset.status = status
                })
            }
        }

        const duration = blockDuration(block.record)
        if (settings.showDuration && status !== 'running' && duration !== null && duration >= settings.durationThreshold * 1000) {
            const label = formatDuration(duration)
            const badge = this.xterm.registerDecoration({
                marker: block.prompt,
                anchor: 'right',
                // With x = 0 xterm leaves the element unpositioned
                x: 1,
                width: label.length + 1,
                layer: 'top',
            })
            if (badge) {
                block.decorations.push(badge)
                badge.onRender(element => {
                    element.classList.add('tabby-blocks-duration')
                    element.dataset.status = status
                    if (element.textContent !== label) {
                        element.textContent = label
                    }
                })
            }
        }
    }
}
