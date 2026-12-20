// Triggers as a JSON file. Pure module.
import { checkRegex } from './regexSafety'
import { MAX_TRIGGERS, Trigger, normalizeTrigger } from './trigger'

const FORMAT = 'tabby-triggers'
const VERSION = 1

export class ImportError extends Error { }

export interface ImportResult {
    triggers: Trigger[]
    /** One line per entry that was left out, naming the entry and the reason */
    rejected: string[]
}

function parseJson (text: string): unknown {
    try {
        return JSON.parse(text)
    } catch {
        throw new ImportError('The file is not valid JSON')
    }
}

export function serializeTriggers (triggers: Trigger[]): string {
    return JSON.stringify({ format: FORMAT, version: VERSION, triggers }, null, 2)
}

/**
 * Reads an export file. Every entry goes through the same clean-up and the same regular
 * expression check as a trigger typed into the settings; one that fails is left out and
 * reported, the rest are kept. Imported triggers get new IDs.
 */
export function parseImport (text: string, newId: () => string): ImportResult {
    const data = parseJson(text)
    const list: unknown = Array.isArray(data) ? data : (data as { triggers?: unknown }|null)?.triggers
    if (!Array.isArray(list)) {
        throw new ImportError('The file does not contain a list of triggers')
    }
    if (list.length > MAX_TRIGGERS) {
        throw new ImportError(`The file contains more than ${MAX_TRIGGERS} triggers`)
    }
    const result: ImportResult = { triggers: [], rejected: [] }
    list.forEach((raw, index) => {
        const trigger = normalizeTrigger(raw, newId())
        const label = `#${index + 1}${trigger?.name ? ` "${trigger.name}"` : ''}`
        if (!trigger) {
            result.rejected.push(`${label}: not a trigger`)
            return
        }
        trigger.id = newId()
        const check = checkRegex(trigger.regex, trigger.caseInsensitive)
        if (!check.ok) {
            result.rejected.push(`${label}: ${check.issues.find(x => x.severity === 'error')?.message ?? 'invalid regular expression'}`)
            return
        }
        if (!trigger.name) {
            trigger.name = trigger.regex.slice(0, 40)
        }
        result.triggers.push(trigger)
    })
    return result
}

/** Appends what was imported, skipping triggers that are already there with the same pattern and name */
export function mergeImport (existing: Trigger[], imported: Trigger[]): { triggers: Trigger[], added: number, skipped: number } {
    const key = (x: Trigger): string => JSON.stringify([x.name, x.regex, x.caseInsensitive])
    const known = new Set(existing.map(key))
    const triggers = [...existing]
    let added = 0
    let skipped = 0
    for (const trigger of imported) {
        if (known.has(key(trigger)) || triggers.length >= MAX_TRIGGERS) {
            skipped++
            continue
        }
        known.add(key(trigger))
        triggers.push(trigger)
        added++
    }
    return { triggers, added, skipped }
}
