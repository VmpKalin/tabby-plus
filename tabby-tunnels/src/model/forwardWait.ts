// Pure module (unit-tested): waiting for a forward somebody else started to settle.

export type ForwardOutcome = 'listening'|'error'|'stopped'|'timeout'

/** The part of tabby-ssh's `ForwardStats` that is needed here */
export interface ForwardStateSource {
    state: string
    changed$: { subscribe: (next: () => void) => { unsubscribe: () => void } }
}

function settled (state: string): ForwardOutcome|null {
    return state === 'listening' || state === 'error' || state === 'stopped' ? state : null
}

/**
 * Resolves once a forward that is `starting` is listening, has failed or was stopped - or after
 * `timeoutMs`. SSHSession.start() starts the profile's own forwards without waiting for them, so
 * right after connecting they are still on their way.
 */
export function waitForForward (source: ForwardStateSource, timeoutMs: number): Promise<ForwardOutcome> {
    const now = settled(source.state)
    if (now) {
        return Promise.resolve(now)
    }
    return new Promise(resolve => {
        let done = false
        let timer: ReturnType<typeof setTimeout>|null = null
        let subscription: { unsubscribe: () => void }|null = null
        const finish = (outcome: ForwardOutcome) => {
            if (done) {
                return
            }
            done = true
            if (timer !== null) {
                clearTimeout(timer)
            }
            subscription?.unsubscribe()
            resolve(outcome)
        }
        subscription = source.changed$.subscribe(() => {
            const outcome = settled(source.state)
            if (outcome) {
                finish(outcome)
            }
        })
        // Set by finish() when the source reports during subscribe()
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (done) {
            // Settled while subscribing
            subscription.unsubscribe()
            return
        }
        timer = setTimeout(() => finish('timeout'), timeoutMs)
    })
}
