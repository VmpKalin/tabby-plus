import { splitExtension } from '../paths'

export type ConflictAction = 'overwrite'|'skip'|'rename'|'resume'

export interface ConflictInfo {
    name: string
    direction: 'upload'|'download'
    sourceSize: number
    sourceModified?: number
    /** Size of the file already at the destination, null when there is none */
    targetSize: number|null
    targetModified?: number
    /** Size of a leftover `.part` file from an interrupted transfer, null when there is none */
    partSize: number|null
    /**
     * The `.part` was written by a transfer to this very destination earlier in this session.
     * Any other file of that name is somebody's data until the user says otherwise.
     */
    partIsOwn?: boolean
}

export interface ConflictAnswer {
    action: ConflictAction
    applyToAll: boolean
}

/** Shows the question to the user; null means the dialog was dismissed */
export type ConflictPrompt = (info: ConflictInfo, actions: ConflictAction[]) => Promise<ConflictAnswer|null>

/** A partial file can be continued when it is a proper prefix by size */
export function canResume (info: ConflictInfo): boolean {
    return info.partSize !== null && info.partSize > 0 && info.partSize < info.sourceSize
}

/**
 * What can be done about this transfer, most likely choice first.
 * Empty when nothing is in the way.
 */
export function availableActions (info: ConflictInfo): ConflictAction[] {
    const resumable = canResume(info)
    if (info.targetSize === null) {
        // Only a partial file: continue it or start over
        if (resumable) {
            return ['resume', 'overwrite', 'skip']
        }
        // A useless one (empty or not smaller than the source) is silently replaced when an
        // earlier attempt of this session left it. Otherwise it may be an unrelated file
        // that merely ends in ".part": ask.
        return info.partSize !== null && !info.partIsOwn ? ['overwrite', 'skip', 'rename'] : []
    }
    return resumable ? ['resume', 'overwrite', 'skip', 'rename'] : ['overwrite', 'skip', 'rename']
}

/**
 * Asks about conflicts one at a time and remembers "apply to all" answers.
 * Transfers run concurrently, so without the serialisation two dialogs would stack up
 * and the second would ignore an "apply to all" given in the first.
 */
export class ConflictPolicy {
    private remembered: ConflictAction|null = null
    private chain: Promise<unknown> = Promise.resolve()

    constructor (private prompt: ConflictPrompt) { }

    /** Forget "apply to all": call when a new batch of transfers is queued */
    reset (): void {
        this.remembered = null
    }

    /** Returns the action to take; null when there is no conflict or the user dismissed the dialog */
    async resolve (info: ConflictInfo): Promise<ConflictAction|null> {
        const actions = availableActions(info)
        if (!actions.length) {
            return null
        }
        const next = this.chain.then(() => this.decide(info, actions))
        this.chain = next.catch(() => null)
        return next
    }

    private async decide (info: ConflictInfo, actions: ConflictAction[]): Promise<ConflictAction|null> {
        if (this.remembered) {
            if (actions.includes(this.remembered)) {
                return this.remembered
            }
            if (this.remembered === 'resume') {
                // "Resume all" on a file that has nothing to resume: the complete file at the
                // destination is left alone rather than transferred again
                return 'skip'
            }
        }
        const answer = await this.prompt(info, actions)
        if (!answer) {
            return null
        }
        if (answer.applyToAll) {
            this.remembered = answer.action
        }
        return answer.action
    }
}

/** "report.txt" -> "report (2).txt" */
export function numberedName (name: string, n: number): string {
    const [stem, extension] = splitExtension(name)
    return `${stem} (${n})${extension}`
}

/** First "name (n).ext" for which `exists` is false */
export async function findFreeName (name: string, exists: (candidate: string) => Promise<boolean>): Promise<string> {
    for (let n = 1; n < 10000; n++) {
        const candidate = numberedName(name, n)
        if (!await exists(candidate)) {
            return candidate
        }
    }
    throw new Error(`Could not find a free name for ${name}`)
}
