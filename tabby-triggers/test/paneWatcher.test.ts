// The watcher against a real xterm.js terminal (it runs without a DOM until it is opened).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CompiledTrigger, compileTrigger } from '../src/model/matcher.ts'
import { readSettings } from '../src/model/settings.ts'
import { Trigger, newTrigger } from '../src/model/trigger.ts'
import { PaneWatcher, WatcherHost } from '../src/paneWatcher.ts'

const xtermModule: any = await import('../../tabby-terminal/node_modules/@xterm/xterm/lib/xterm.mjs').catch(() => null)

interface Hit { id: string, text: string }
interface Painted { line: number, x: number, width: number, bg?: string, fg?: string }

class Host implements WatcherHost {
    settings = readSettings({})
    generation = 0
    compiled: CompiledTrigger[] = []
    hits: Hit[] = []
    paused = new Set<string>()
    timings = 0

    set (triggers: Partial<Trigger>[], settings: Record<string, unknown> = {}): void {
        this.settings = readSettings(settings)
        this.compiled = triggers.map((x, i) => compileTrigger({
            ...newTrigger(`t${i}`),
            name: `T${i}`,
            highlight: { enabled: true, foreground: '', background: 'red', wholeLine: false },
            ...x,
        })!)
        this.generation++
    }

    triggersFor (): CompiledTrigger[] { return this.compiled }
    isPaused (compiled: CompiledTrigger): boolean { return this.paused.has(compiled.trigger.id) }
    recordTiming (): void { this.timings++ }
    perform (_watcher: PaneWatcher, compiled: CompiledTrigger, text: string): void { this.hits.push({ id: compiled.trigger.id, text }) }
    runOutside (callback: () => void): void { callback() }
}

function setup (triggers: Partial<Trigger>[], settings: Record<string, unknown> = {}, terminal: Record<string, unknown> = {}) {
    const term = new xtermModule.Terminal({ allowProposedApi: true, cols: 20, rows: 5, scrollback: 100, ...terminal })
    const host = new Host()
    host.set(triggers, settings)
    const watcher = new PaneWatcher({ title: 'tab' } as any, term, {}, host)
    const write = async (data: string): Promise<void> => new Promise(resolve => term.write(data, resolve))
    const settle = async (): Promise<void> => {
        // The debounce, then as many slices as it takes
        for (let i = 0; i < 200; i++) {
            await new Promise(resolve => setTimeout(resolve, 60))
            if (!(watcher as any).scheduled) {
                return
            }
        }
    }
    // xterm itself can leave a disposed decoration in its list after an erase; those are not drawn
    const painted = (): Painted[] => [...term._core._decorationService.decorations].filter((d: any) => !d.isDisposed).map((d: any) => ({
        line: d.marker.line, x: d.options.x, width: d.options.width, bg: d.options.backgroundColor, fg: d.options.foregroundColor,
    }))
    return { term, host, watcher, write, settle, painted }
}

describe('PaneWatcher', { skip: !xtermModule && 'xterm.js is not installed' }, () => {
    it('examines a line once the cursor has left it, and paints the match', async () => {
        const { host, watcher, write, settle, painted } = setup([{ regex: 'error' }])
        await write('an error he')
        await settle()
        assert.deepEqual(host.hits, [])
        await write('re\r\nfine\r\n')
        await settle()
        assert.deepEqual(host.hits, [{ id: 't0', text: 'error' }])
        assert.deepEqual(painted(), [{ line: 0, x: 3, width: 5, bg: '#d13438', fg: undefined }])
        assert.equal(watcher.highlightCount, 1)
        await write('more\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
    })

    it('leaves what was on screen before it started alone', async () => {
        const term = new xtermModule.Terminal({ allowProposedApi: true, cols: 20, rows: 5 })
        await new Promise<void>(resolve => term.write('old error\r\n', resolve))
        const host = new Host()
        host.set([{ regex: 'error' }])
        const watcher = new PaneWatcher({} as any, term, {}, host)
        await new Promise<void>(resolve => term.write('new error\r\n', resolve))
        await new Promise(resolve => setTimeout(resolve, 150))
        assert.equal(host.hits.length, 1)
        assert.equal(watcher.highlightCount, 1)
    })

    it('does not take a restored screen that is still being written for new output', async () => {
        const term = new xtermModule.Terminal({ allowProposedApi: true, cols: 20, rows: 5 })
        // Queued, not parsed yet: this is how a saved session comes back
        term.write('restored error\r\n')
        const host = new Host()
        host.set([{ regex: 'error' }])
        const watcher = new PaneWatcher({} as any, term, {}, host)
        assert.ok(!watcher.isActive)
        term.write('fresh error\r\n')
        await new Promise(resolve => setTimeout(resolve, 200))
        assert.ok(watcher.isActive)
        assert.equal(host.hits.length, 1)
        assert.equal(watcher.highlightCount, 1)
    })

    it('matches across a wrap and paints each row', async () => {
        const { host, write, settle, painted } = setup([{ regex: 'needle' }])
        await write(`${'x'.repeat(17)}needle tail\r\n`)
        await settle()
        assert.deepEqual(host.hits, [{ id: 't0', text: 'needle' }])
        assert.deepEqual(painted().map(({ line, x, width }) => ({ line, x, width })), [{ line: 0, x: 17, width: 3 }, { line: 1, x: 0, width: 3 }])
    })

    it('paints whole lines over every row of a wrapped line, with both colours', async () => {
        const { write, settle, painted } = setup([{ regex: 'needle', highlight: { enabled: true, foreground: '#00ff00', background: 'black', wholeLine: true } }])
        await write(`${'x'.repeat(17)}needle tail\r\n`)
        await settle()
        assert.deepEqual(painted(), [
            { line: 0, x: 0, width: 20, bg: '#000000', fg: '#00ff00' },
            { line: 1, x: 0, width: 20, bg: '#000000', fg: '#00ff00' },
        ])
    })

    it('puts the highlight on the right cells after wide characters', async () => {
        const { write, settle, painted } = setup([{ regex: 'err' }, { regex: '文' }])
        await write('中文 err\r\n')
        await settle()
        assert.deepEqual(painted().map(({ x, width }) => ({ x, width })).sort((a, b) => a.x - b.x), [{ x: 2, width: 2 }, { x: 5, width: 3 }])
    })

    it('sees text, not bytes: escape sequences neither split nor fake a match', async () => {
        const { host, write, settle } = setup([{ regex: 'error' }, { regex: 'secret' }])
        await write('er\u001b[1;31mror\u001b[0m\r\n')
        await write('\u001b]0;secret title\u0007ok\r\n')
        await write('sec\u001b[8mret\r\n')
        await settle()
        assert.deepEqual(host.hits, [{ id: 't0', text: 'error' }, { id: 't1', text: 'secret' }])
    })

    it('runs every trigger, skips paused ones, and does nothing without a highlight colour', async () => {
        const { host, watcher, write, settle } = setup([
            { regex: 'a' },
            { regex: 'b' },
            { regex: 'c', highlight: { enabled: true, foreground: '', background: '', wholeLine: false } },
            { regex: 'd', highlight: { enabled: false, foreground: 'red', background: '', wholeLine: false } },
        ])
        host.paused.add('t1')
        await write('a b c d\r\n')
        await settle()
        assert.deepEqual(host.hits.map(x => x.id), ['t0', 't2', 't3'])
        assert.equal(watcher.highlightCount, 1)
        assert.equal(host.timings, 3)
    })

    it('caps matches per line and the length examined', async () => {
        const { host, watcher, write, settle } = setup([{ regex: 'a' }, { regex: 'z' }], { maxMatchesPerLine: 3, maxLineLength: 80 }, { cols: 200 })
        await write(`${'a'.repeat(100)}z\r\n`)
        await settle()
        assert.deepEqual(host.hits.map(x => x.id), ['t0'])
        assert.equal(watcher.highlightCount, 3)
    })

    it('applies a pattern\'s own line limit', async () => {
        const { host, write, settle } = setup([{ regex: '.*a.*b' }], {}, { cols: 400 })
        assert.equal(host.compiled[0].lineLimit, 250)
        await write(`${'x'.repeat(260)}ab\r\nab\r\n`)
        await settle()
        assert.deepEqual(host.hits.map(x => x.text), ['ab'])
    })

    it('keeps at most the configured number of highlights, dropping the oldest', async () => {
        const { watcher, write, settle, painted } = setup([{ regex: 'hit' }], { maxDecorations: 5 }, { rows: 30 })
        for (let i = 0; i < 12; i++) {
            await write(`hit ${i}\r\n`)
        }
        await settle()
        assert.equal(watcher.highlightCount, 5)
        assert.deepEqual(painted().map(x => x.line), [7, 8, 9, 10, 11])
    })

    it('lets highlights go when their line leaves the scrollback', async () => {
        const { watcher, write, settle, painted } = setup([{ regex: 'hit' }], {}, { scrollback: 10 })
        await write('hit\r\n')
        await settle()
        assert.equal(watcher.highlightCount, 1)
        await write('filler\r\n'.repeat(40))
        await settle()
        assert.equal(watcher.highlightCount, 0)
        assert.deepEqual(painted(), [])
    })

    it('clears highlights on request', async () => {
        const { watcher, write, settle, painted } = setup([{ regex: 'hit' }])
        await write('hit\r\nhit\r\n')
        await settle()
        assert.equal(watcher.highlightCount, 2)
        watcher.clearHighlights()
        assert.equal(watcher.highlightCount, 0)
        assert.deepEqual(painted(), [])
    })

    it('skips the alternate screen and carries on afterwards', async () => {
        const { host, write, settle } = setup([{ regex: 'hit' }])
        await write('hit 1\r\n')
        await settle()
        await write('\u001b[?1049hhit in editor\r\nhit again\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
        await write('\u001b[?1049lhit 2\r\n')
        await settle()
        assert.equal(host.hits.length, 2)
    })

    it('can notify from the alternate screen when asked to, without highlights', async () => {
        const { host, watcher, write, settle } = setup([{ regex: 'hit' }], { skipAlternateScreen: false })
        await write('\u001b[?1049hhit in editor\r\nx')
        await settle()
        assert.equal(host.hits.length, 1)
        assert.equal(watcher.highlightCount, 0)
    })

    it('ignores output printed while switched off', async () => {
        const { host, watcher, write, settle } = setup([{ regex: 'hit' }])
        watcher.enabled = false
        watcher.refresh()
        assert.ok(!watcher.isActive)
        await write('hit while off\r\n')
        await settle()
        watcher.enabled = true
        watcher.refresh()
        await write('hit while on\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
    })

    it('follows changes to the triggers and the master switch', async () => {
        const { host, watcher, write, settle } = setup([])
        assert.ok(!watcher.isActive)
        await write('hit 0\r\n')
        host.set([{ regex: 'hit' }])
        watcher.refresh()
        assert.ok(watcher.isActive)
        await write('hit 1\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
        host.set([{ regex: 'hit' }], { enabled: false })
        watcher.refresh()
        await write('hit 2\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
    })

    it('re-examines lines after the screen is cleared, without the stale highlights', async () => {
        const { host, watcher, write, settle, painted } = setup([{ regex: 'hit' }])
        await write('hit a\r\nhit b\r\nhit c\r\n')
        await settle()
        assert.equal(watcher.highlightCount, 3)
        await write('\u001b[H\u001b[2Jhit d\r\n')
        await settle()
        assert.equal(host.hits.length, 4)
        assert.deepEqual(painted().map(x => x.line), [0])
    })

    it('re-examines the lines a program printed after moving the cursor up', async () => {
        const { host, watcher, write, settle, painted } = setup([{ regex: 'hit' }], {}, { rows: 10 })
        await write('hit a\r\nplain\r\nplain\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
        // Up two lines, overwrite them, and stop there
        await write('\u001b[2Ahit b\r\n')
        await settle()
        // Repainted, but nothing above where output had got to notifies a second time
        assert.equal(host.hits.length, 1)
        assert.deepEqual(painted().map(x => x.line), [0, 1])
        assert.equal(watcher.highlightCount, 2)
        await write('hit c\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
        assert.deepEqual(painted().map(x => x.line), [0, 1, 2])
        // Past the old place, lines are new again
        await write('hit d\r\n')
        await settle()
        assert.equal(host.hits.length, 2)
        assert.equal((watcher as any).seenUntil.normal, null)
    })

    it('does not repeat actions for old lines while a program keeps redrawing below them', async () => {
        const { host, write, settle } = setup([{ regex: 'hit' }], {}, { rows: 10 })
        await write('hit old\r\nprogress 0\r\nstatus\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
        for (let i = 1; i <= 5; i++) {
            // Up two, redraw one line, and be caught there by the watcher
            await write(`\u001b[2Aprogress ${i}\r\n`)
            await settle()
            await write('status\r\n')
            await settle()
        }
        assert.equal(host.hits.length, 1)
        await write('hit new\r\n')
        await settle()
        assert.equal(host.hits.length, 2)
    })

    it('skips rather than queues when output floods, and still sees the newest lines', async () => {
        const { host, watcher, write, settle } = setup([{ regex: 'hit' }], { maxBacklogLines: 500 }, { scrollback: 100000 })
        await write('hit early\r\n')
        await settle()
        // Arrives in one piece, as a flood does between two looks at the buffer
        await write(`${'hit flood\r\n'.repeat(30000)}hit last\r\n`)
        await settle()
        assert.ok(host.hits.length < 1000, `${host.hits.length} lines examined`)
        assert.ok(host.hits.length >= 100)
        // Only what is on screen at the end is painted
        assert.ok(watcher.highlightCount >= 4 && watcher.highlightCount <= 10, `${watcher.highlightCount} highlights`)
        await write('hit after\r\n')
        await settle()
        assert.equal(host.hits.at(-1)?.text, 'hit')
    })

    it('recovers when its place scrolls out of a short scrollback', async () => {
        const { host, write, settle } = setup([{ regex: 'hit' }], {}, { scrollback: 20 })
        await write(`${'hit flood\r\n'.repeat(5000)}`)
        await settle()
        const before = host.hits.length
        assert.ok(before > 0 && before <= 30, `${before}`)
        await write('hit after\r\n')
        await settle()
        assert.equal(host.hits.length, before + 1)
    })

    it('stops for good when disposed', async () => {
        const { host, watcher, write, settle, painted } = setup([{ regex: 'hit' }])
        await write('hit\r\n')
        await settle()
        watcher.dispose()
        assert.deepEqual(painted(), [])
        await write('hit\r\n')
        await settle()
        assert.equal(host.hits.length, 1)
    })
})
