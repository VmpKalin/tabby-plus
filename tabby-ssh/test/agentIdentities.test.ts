import assert from 'node:assert/strict'
import test from 'node:test'
import { Subject } from 'rxjs'
import { listAgentIdentities, parseIdentitiesAnswer } from '../src/session/agentIdentities.ts'

const str = (value: string): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(value.length)
    return Buffer.concat([length, Buffer.from(value)])
}
const answer = (count: number, ...strings: string[]): Buffer => Buffer.concat([Buffer.from([12, 0, 0, 0, count]), ...strings.map(str)])
const framed = (body: Buffer): Buffer => str(body.toString('latin1'))

function agent (reply: (data$: Subject<Uint8Array>) => void) {
    const state = { closed: false, written: [] as number[] }
    const data$ = new Subject<Uint8Array>()
    return {
        state,
        connect: async () => ({
            data$,
            write: async (data: Uint8Array) => {
                state.written.push(...data)
                reply(data$)
            },
            close: async () => { state.closed = true },
        }),
    }
}

test('parses keys; refuses failures and truncated answers', () => {
    assert.deepEqual(parseIdentitiesAnswer(answer(2, 'k1', 'a', 'k2', ''))?.map(String), ['k1', 'k2'])
    assert.deepEqual(parseIdentitiesAnswer(answer(0)), [])
    assert.equal(parseIdentitiesAnswer(Buffer.from([5])), null)
    assert.equal(parseIdentitiesAnswer(answer(2, 'k1', 'a')), null)
    assert.equal(parseIdentitiesAnswer(answer(1, 'k1', 'a').subarray(0, 8)), null)
})

test('reassembles an answer that arrives in pieces and closes the stream', async () => {
    const whole = framed(answer(1, 'key', 'me'))
    const { connect, state } = agent(data$ => {
        data$.next(whole.subarray(0, 3))
        data$.next(whole.subarray(3, 9))
        data$.next(whole.subarray(9))
    })
    assert.deepEqual((await listAgentIdentities(connect))?.map(String), ['key'])
    assert.deepEqual(state.written, [0, 0, 0, 1, 11])
    assert.equal(state.closed, true)
})

test('an agent that is silent, gone or unreachable yields null', async () => {
    assert.equal(await listAgentIdentities(agent(() => null).connect, 20), null)
    assert.equal(await listAgentIdentities(agent(data$ => data$.complete()).connect), null)
    assert.equal(await listAgentIdentities(async () => { throw new Error('no socket') }), null)
})
