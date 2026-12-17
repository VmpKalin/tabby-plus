/**
 * Tabby Plus: asks an SSH agent which keys it holds (draft-ietf-sshm-ssh-agent, REQUEST_IDENTITIES).
 *
 * Asking the agent to sign with a key it does not hold fails inside russh in a way that leaves
 * the connection unusable ("Inconsistent"), so the key file that comes next would fail too.
 */
const REQUEST_IDENTITIES = 11
const IDENTITIES_ANSWER = 12
const MAX_ANSWER = 256 * 1024

interface AgentStream {
    data$: { subscribe: (next: (data: Uint8Array) => void, error?: (error: any) => void, complete?: () => void) => { unsubscribe: () => void } }
    write: (data: Uint8Array) => Promise<void>
    close: () => Promise<void>
}

/** Public key blobs in a complete answer (without its length prefix); null if it is not one */
export function parseIdentitiesAnswer (answer: Buffer): Buffer[]|null {
    if (answer.length < 5 || answer[0] !== IDENTITIES_ANSWER) {
        return null
    }
    const count = answer.readUInt32BE(1)
    const keys: Buffer[] = []
    let offset = 5
    const readString = (): Buffer|null => {
        if (offset + 4 > answer.length) {
            return null
        }
        const end = offset + 4 + answer.readUInt32BE(offset)
        if (end > answer.length) {
            return null
        }
        const value = answer.subarray(offset + 4, end)
        offset = end
        return value
    }
    for (let i = 0; i < count; i++) {
        const blob = readString()
        // the comment
        if (!blob || !readString()) {
            return null
        }
        keys.push(blob)
    }
    return keys
}

async function query (connect: () => Promise<AgentStream>): Promise<Buffer[]|null> {
    const stream = await connect()
    try {
        return await new Promise<Buffer[]|null>((resolve, reject) => {
            let received = Buffer.alloc(0)
            stream.data$.subscribe(data => {
                received = Buffer.concat([received, data])
                if (received.length < 4) {
                    return
                }
                const length = received.readUInt32BE(0)
                if (length > MAX_ANSWER) {
                    resolve(null)
                } else if (received.length >= 4 + length) {
                    resolve(parseIdentitiesAnswer(received.subarray(4, 4 + length)))
                }
            }, reject, () => resolve(null))
            stream.write(Buffer.from([0, 0, 0, 1, REQUEST_IDENTITIES])).catch(reject)
        })
    } finally {
        stream.close().catch(() => null)
    }
}

/** Public keys the agent holds, or null if it did not say: callers then proceed as if not asked */
export async function listAgentIdentities (connect: () => Promise<AgentStream>, timeout = 2000): Promise<Buffer[]|null> {
    let timer: any = null
    try {
        return await Promise.race([
            query(connect),
            new Promise<null>(resolve => {
                timer = setTimeout(() => resolve(null), timeout)
            }),
        ])
    } catch {
        return null
    } finally {
        clearTimeout(timer)
    }
}
