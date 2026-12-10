// "Copy to my profiles" for hosts imported from ~/.ssh/config.
//
// Pure module (tested in tabby-ssh/test/importCopy.test.ts): decides which editable profiles to
// create or update for a set of linked (read-only) profiles. Nothing here touches the config.
//
// A copy remembers where it came from (`importedFrom.id`) and what was imported
// (`importedFrom.options`). Copying again therefore never duplicates a host, and it only updates
// the options the user has not changed since: an option is replaced by the new imported value
// only if it still equals the value that was imported last time.

export const LINKED_ID_PREFIX = 'openssh-config:'
const LINKED_NAME_SUFFIXES = [' (.ssh/config)', ' (.ssh/config jump)']

export interface CopyableProfile {
    id?: string
    type?: string
    name?: string
    group?: string
    options?: Record<string, any>
    importedFrom?: { id: string, options: Record<string, any> }
    [key: string]: any
}

export interface CopyPlan {
    /** new profiles, complete with ids */
    create: CopyableProfile[]
    /** existing profiles with refreshed content (same ids) */
    update: CopyableProfile[]
    /** existing copies that needed no change */
    unchanged: number
}

export function isLinkedProfile (profile: CopyableProfile): boolean {
    return !!profile.id?.startsWith(LINKED_ID_PREFIX)
}

export function copiedProfileName (linkedName: string): string {
    for (const suffix of LINKED_NAME_SUFFIXES) {
        if (linkedName.endsWith(suffix)) {
            return linkedName.slice(0, -suffix.length)
        }
    }
    return linkedName
}

function clone<T> (value: T): T {
    return value === undefined ? value : JSON.parse(JSON.stringify(value))
}

function stable (value: unknown): string {
    // String(): JSON.stringify(undefined) is undefined, whatever its declared type says
    return String(JSON.stringify(value, (_key, v) => {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
        }
        return v
    }))
}

/**
 * @param linked    all linked profiles currently imported
 * @param existing  the user's own profiles
 * @param ids       linked profiles to copy; the jump hosts they need are copied along
 * @param groupId   group for newly created copies
 * @param newId     id generator for new profiles
 */
export function planImportedCopies (
    linked: CopyableProfile[],
    existing: CopyableProfile[],
    ids: string[],
    groupId: string|undefined,
    newId: (name: string) => string,
): CopyPlan {
    const linkedById = new Map(linked.filter(p => p.id).map(p => [p.id!, p]))

    // A copy must not depend on the linked profiles (the import can be switched off), so the
    // whole jump chain is copied with it
    const wanted: CopyableProfile[] = []
    const visit = (id: string|undefined) => {
        const profile = id ? linkedById.get(id) : undefined
        if (!profile || wanted.includes(profile)) {
            return
        }
        wanted.push(profile)
        visit(profile.options?.jumpHost)
    }
    ids.forEach(visit)

    // linked id -> id of its copy (existing or about to be created)
    const copyIds = new Map<string, string>()
    const existingCopies = new Map<string, CopyableProfile>()
    for (const profile of existing) {
        if (profile.importedFrom?.id && profile.id && !existingCopies.has(profile.importedFrom.id)) {
            existingCopies.set(profile.importedFrom.id, profile)
            copyIds.set(profile.importedFrom.id, profile.id)
        }
    }
    for (const profile of wanted) {
        if (!copyIds.has(profile.id!)) {
            copyIds.set(profile.id!, newId(copiedProfileName(profile.name ?? '')))
        }
    }

    // Options as they have to look in a copy: jump hosts point at copies
    const localize = (options: Record<string, any>|undefined): Record<string, any> => {
        const result = clone(options ?? {})
        if (typeof result.jumpHost === 'string' && copyIds.has(result.jumpHost)) {
            result.jumpHost = copyIds.get(result.jumpHost)
        }
        return result
    }

    const plan: CopyPlan = { create: [], update: [], unchanged: 0 }
    for (const source of wanted) {
        const fresh = localize(source.options)
        const snapshot = { id: source.id!, options: clone(source.options ?? {}) }
        const current = existingCopies.get(source.id!)
        if (!current) {
            plan.create.push({
                id: copyIds.get(source.id!),
                type: source.type ?? 'ssh',
                name: copiedProfileName(source.name ?? ''),
                group: groupId,
                options: fresh,
                importedFrom: snapshot,
            })
            continue
        }
        const previous = localize(current.importedFrom!.options)
        const options = clone(current.options ?? {})
        for (const key of new Set([...Object.keys(previous), ...Object.keys(fresh)])) {
            // Untouched since the last import -> follow the config file; edited -> keep the edit
            if (stable(options[key]) === stable(previous[key])) {
                if (key in fresh) {
                    options[key] = fresh[key]
                } else {
                    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                    delete options[key]
                }
            }
        }
        if (stable(options) === stable(current.options ?? {}) && stable(snapshot) === stable(current.importedFrom)) {
            plan.unchanged++
            continue
        }
        plan.update.push({ ...clone(current), options, importedFrom: snapshot })
    }
    return plan
}
