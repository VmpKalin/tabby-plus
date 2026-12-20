import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { MAX_COMMAND_LINE_LENGTH, Osc133Machine, blockDuration, parseMark } from '../src/model/osc133'

const feed = (machine: Osc133Machine, data: string, now = 0, cursor?: string) => {
    const mark = parseMark(data)
    assert.ok(mark, `mark ${data} should parse`)
    return machine.feed(mark, now, cursor).map(x => `${x.type}${x.type === 'prompt' ? x.fresh ? '+' : '=' : ''}#${x.block.id}`)
}

test('the four marks parse, everything else is ignored', () => {
    assert.deepEqual(parseMark('A'), { kind: 'A', exitCode: null, secondary: false, commandLine: null })
    assert.equal(parseMark('B')?.kind, 'B')
    assert.equal(parseMark('C')?.kind, 'C')
    assert.equal(parseMark('D')?.kind, 'D')
    for (const garbage of ['', 'E', 'a', 'AB', 'A1', 'P;k=i', 'L', ' A', '133;A', 'D0']) {
        assert.equal(parseMark(garbage), null, JSON.stringify(garbage))
    }
    assert.equal(parseMark(undefined as any), null)
    assert.equal(parseMark(42 as any), null)
})

test('options of the prompt mark: only an initial prompt starts a block', () => {
    assert.equal(parseMark('A;cl=m;aid=123')?.secondary, false)
    assert.equal(parseMark('A;k=i')?.secondary, false)
    assert.equal(parseMark('A;k=s')?.secondary, true)
    assert.equal(parseMark('A;redraw=0;k=c')?.secondary, true)
    assert.equal(parseMark('A;k=r')?.secondary, true)
    assert.equal(parseMark('A;special_key=1')?.secondary, false)
})

test('exit status: integers only, anything else is unknown', () => {
    const exit = (data: string) => parseMark(data)?.exitCode
    assert.equal(exit('D;0'), 0)
    assert.equal(exit('D;1'), 1)
    assert.equal(exit('D;130'), 130)
    assert.equal(exit('D;-1'), -1)
    assert.equal(exit('D;3221225786'), 3221225786)
    assert.equal(exit('D; 2 '), 2)
    assert.equal(exit('D;2;aid=77'), 2)
    assert.equal(exit('D;0;err=;aid=1'), 0)
    for (const garbage of ['D', 'D;', 'D;;1', 'D;abc', 'D;1e3', 'D;0x10', 'D;1.5', 'D;--1', 'D;+1', 'D;12345678901', 'D;$(id)', 'D;err=2', 'D;1 2', 'D;\u0661']) {
        assert.equal(exit(garbage), null, JSON.stringify(garbage))
    }
})

test('command line reported by the shell is decoded and bounded', () => {
    assert.equal(parseMark('C')?.commandLine, null)
    assert.equal(parseMark('C;cmdline_url=echo%20hi%3B%20ls')?.commandLine, 'echo hi; ls')
    assert.equal(parseMark('C;aid=1;cmdline_url=ls')?.commandLine, 'ls')
    assert.equal(parseMark('C;cmdline_url=%E0%A4%A')?.commandLine, null, 'broken percent-encoding')
    assert.equal(parseMark('C;cmdline=ls')?.commandLine, null, 'shell-quoted form is not interpreted')
    assert.equal(parseMark(`C;cmdline_url=${'a'.repeat(100000)}`)?.commandLine?.length, MAX_COMMAND_LINE_LENGTH)
    // The option is not looked for in the other marks
    assert.equal(parseMark('A;cmdline_url=x')?.commandLine, null)
})

test('a normal command: prompt, input, running, finished', () => {
    const machine = new Osc133Machine()
    assert.equal(machine.detected, false)
    assert.deepEqual(feed(machine, 'A', 1000), ['prompt+#1'])
    assert.equal(machine.detected, true)
    assert.deepEqual(feed(machine, 'B', 1001), ['input#1'])
    assert.deepEqual(feed(machine, 'C', 2000), ['running#1'])
    assert.equal(machine.current?.state, 'running')
    assert.deepEqual(feed(machine, 'D;3', 7000), ['finished#1'])
    assert.deepEqual(
        { ...machine.current },
        { id: 1, state: 'done', exitCode: 3, startedAt: 2000, endedAt: 7000, explicitEnd: true, commandLine: null },
    )
    assert.equal(blockDuration(machine.current!), 5000)
    assert.deepEqual(feed(machine, 'A', 7001), ['prompt+#2'])
})

test('what bash, zsh and PowerShell snippets send: D before every prompt, also the first', () => {
    const machine = new Osc133Machine()
    assert.deepEqual(feed(machine, 'D;0'), [])
    assert.equal(machine.current, null)
    assert.deepEqual(feed(machine, 'A'), ['prompt+#1'])
    assert.deepEqual(feed(machine, 'B'), ['input#1'])
    // Empty line or Ctrl-C: D with the old status, then the prompt again - still the same block
    assert.deepEqual(feed(machine, 'D;130'), [])
    assert.deepEqual(feed(machine, 'A'), ['prompt=#1'])
    assert.equal(machine.current?.state, 'prompt')
    assert.deepEqual(feed(machine, 'B'), ['input#1'])
    assert.deepEqual(feed(machine, 'C'), ['running#1'])
    assert.deepEqual(feed(machine, 'D;0'), ['finished#1'])
    assert.equal(machine.current?.exitCode, 0)
})

test('a prompt that is drawn again does not make a new block', () => {
    const machine = new Osc133Machine()
    feed(machine, 'A')
    assert.deepEqual(feed(machine, 'A'), ['prompt=#1'])
    assert.deepEqual(feed(machine, 'B'), ['input#1'])
    assert.deepEqual(feed(machine, 'B'), ['input#1'], 'fish repaints its prompt')
    assert.deepEqual(feed(machine, 'A;k=s'), [], 'continuation prompt')
    assert.equal(machine.current?.state, 'input')
})

test('missing D: the next prompt ends the command without a status', () => {
    const machine = new Osc133Machine()
    feed(machine, 'A', 0)
    feed(machine, 'C', 100)
    const running = machine.current!
    assert.deepEqual(feed(machine, 'A', 900), ['finished#1', 'prompt+#2'])
    assert.deepEqual(
        { state: running.state, exitCode: running.exitCode, explicitEnd: running.explicitEnd, endedAt: running.endedAt },
        { state: 'done', exitCode: null, explicitEnd: false, endedAt: 900 },
    )
    // The late D of the outer command belongs to nothing
    assert.deepEqual(feed(machine, 'D;0', 950), [])
    assert.equal(machine.current?.id, 2)
    assert.equal(machine.current?.state, 'prompt')
})

test('nested shell: inner commands are blocks, the outer D is dropped', () => {
    const machine = new Osc133Machine()
    feed(machine, 'A'); feed(machine, 'B'); feed(machine, 'C') // outer runs `ssh host`
    assert.deepEqual(feed(machine, 'A'), ['finished#1', 'prompt+#2'])
    feed(machine, 'B'); feed(machine, 'C')
    assert.deepEqual(feed(machine, 'D;1'), ['finished#2'])
    assert.deepEqual(feed(machine, 'A'), ['prompt+#3'])
    feed(machine, 'B')
    assert.deepEqual(feed(machine, 'C'), ['running#3']) // `exit`
    assert.deepEqual(feed(machine, 'D;0'), ['finished#3']) // outer shell reports ssh
    assert.deepEqual(feed(machine, 'A'), ['prompt+#4'])
})

test('out of order and missing marks never throw and never invent a result', () => {
    const machine = new Osc133Machine()
    // C with nothing before it: the block starts where the output starts
    assert.deepEqual(feed(machine, 'C', 10, '5:0'), ['prompt+#1', 'running#1'])
    assert.deepEqual(feed(machine, 'C', 20, '5:0'), [], 'the same C sent twice')
    assert.deepEqual(feed(machine, 'B', 25), [], 'B while running')
    assert.equal(machine.current?.startedAt, 10)
    assert.deepEqual(feed(machine, 'D', 30), ['finished#1'])
    assert.equal(machine.current?.exitCode, null)
    assert.equal(machine.current?.explicitEnd, true)
    assert.deepEqual(feed(machine, 'D;1', 40), [], 'second D')
    assert.equal(machine.current?.exitCode, null)
    // B after a finished block without A: a new block
    assert.deepEqual(feed(machine, 'B', 50), ['prompt+#2', 'input#2'])
    // C straight after a finished block
    feed(machine, 'C', 60); feed(machine, 'D;0', 70)
    assert.deepEqual(feed(machine, 'C', 80), ['prompt+#3', 'running#3'])
    // A straight from prompt to running without B
    feed(machine, 'D;0', 90)
    feed(machine, 'A', 100)
    assert.deepEqual(feed(machine, 'C', 110), ['running#4'])
})

test('the command line from the shell is kept with the block', () => {
    const machine = new Osc133Machine()
    feed(machine, 'A')
    feed(machine, 'C;cmdline_url=make%20all')
    assert.equal(machine.current?.commandLine, 'make all')
})

test('a clock that goes backwards gives a zero duration, not a negative one', () => {
    const machine = new Osc133Machine()
    feed(machine, 'A', 5000)
    feed(machine, 'C', 5000)
    feed(machine, 'D;0', 1000)
    assert.equal(blockDuration(machine.current!), 0)
    assert.equal(blockDuration({ startedAt: null, endedAt: 5 }), null)
    assert.equal(blockDuration({ startedAt: 5, endedAt: null }), null)
})

test('reset forgets the block and the detection', () => {
    const machine = new Osc133Machine()
    feed(machine, 'A'); feed(machine, 'C')
    machine.reset()
    assert.equal(machine.current, null)
    assert.equal(machine.detected, false)
    assert.deepEqual(feed(machine, 'D;0'), [])
    // Ids are not reused
    assert.deepEqual(feed(machine, 'A'), ['prompt+#2'])
})

test('a flood of marks stays one block at a time', () => {
    const machine = new Osc133Machine()
    for (let i = 0; i < 10000; i++) {
        feed(machine, 'A', i)
    }
    assert.equal(machine.current?.id, 1)
    for (let i = 0; i < 1000; i++) {
        feed(machine, 'C', i, 'x'); feed(machine, 'D;0', i, 'x')
    }
    assert.equal(machine.current?.id, 1000)
})

test('C while a command runs: the shell lost its prompt hooks, the old command is over', () => {
    // bash after `source ~/.bashrc` with an older snippet: PS0 still sends C, nothing sends D or A
    const machine = new Osc133Machine()
    feed(machine, 'A', 0, '0:0'); feed(machine, 'B', 0, '0:2')
    assert.deepEqual(feed(machine, 'C', 100, '1:0'), ['running#1'])
    const first = machine.current!
    assert.deepEqual(feed(machine, 'C', 5000, '3:0'), ['finished#1', 'prompt+#2', 'running#2'])
    assert.deepEqual(
        { state: first.state, exitCode: first.exitCode, explicitEnd: first.explicitEnd, endedAt: first.endedAt },
        { state: 'done', exitCode: null, explicitEnd: false, endedAt: 5000 },
    )
    assert.equal(machine.current?.startedAt, 5000)
    assert.deepEqual(feed(machine, 'C', 9000, '7:0'), ['finished#2', 'prompt+#3', 'running#3'])
    // Without a cursor position every C counts
    assert.deepEqual(feed(machine, 'C', 9500), ['finished#3', 'prompt+#4', 'running#4'])
    // The hooks are back: a D ends the command as usual
    assert.deepEqual(feed(machine, 'D;0', 9900, '9:0'), ['finished#4'])
    assert.equal(machine.current?.explicitEnd, true)
})
