/*
 * Tags, note and favourite flag of a profile, and how a profile turns into searchable text.
 * Pure: no Angular or tabby imports.
 */

export interface ProfileMeta {
    tags: string[]
    notes: string
    favorite: boolean
}

/** The part of a profile the switcher reads */
export interface ProfileLike {
    id?: string
    type: string
    name: string
    options?: Record<string, any>
}

export interface ProfileSearchFields {
    host?: string
    detail?: string
    keywords: string[]
}

const NOTE_EXCERPT_LENGTH = 80

export const EMPTY_PROFILE_META: ProfileMeta = { tags: [], notes: '', favorite: false }

/** Splits on commas and line breaks, drops a leading `#`, removes blanks and repeats (ignoring case) */
export function parseTags (text: string): string[] {
    const seen = new Set<string>()
    const tags: string[] = []
    for (let tag of text.split(/[,\n]/)) {
        tag = tag.trim().replace(/^#+/, '').trim()
        if (tag && !seen.has(tag.toLowerCase())) {
            seen.add(tag.toLowerCase())
            tags.push(tag)
        }
    }
    return tags
}

export function formatTags (tags: readonly string[]): string {
    return tags.join(', ')
}

/** Reads the three keys from a profile object or a stored record, whatever else is in it */
export function readProfileMeta (source: unknown): ProfileMeta {
    const record = (source ?? {}) as Record<string, unknown>
    return {
        tags: Array.isArray(record.tags) ? parseTags(record.tags.filter(x => typeof x === 'string').join(',')) : [],
        notes: typeof record.notes === 'string' ? record.notes : '',
        favorite: record.favorite === true,
    }
}

export function isEmptyProfileMeta (meta: ProfileMeta): boolean {
    return !meta.tags.length && !meta.notes.trim() && !meta.favorite
}

/** Only what differs from "nothing set", so untouched profiles stay as they were in the config */
export function compactProfileMeta (meta: ProfileMeta): Partial<ProfileMeta> {
    const result: Partial<ProfileMeta> = {}
    if (meta.tags.length) {
        result.tags = [...meta.tags]
    }
    if (meta.notes.trim()) {
        result.notes = meta.notes
    }
    if (meta.favorite) {
        result.favorite = true
    }
    return result
}

/** A copy of the profile with the three keys replaced; every other key is kept */
export function applyProfileMeta<T extends object> (profile: T, meta: ProfileMeta): T {
    const copy: any = { ...profile }
    delete copy.tags
    delete copy.notes
    delete copy.favorite
    return Object.assign(copy, compactProfileMeta(meta))
}

/** `user@host`, with the port when it is not the protocol's default */
export function profileHost (profile: ProfileLike): string|undefined {
    const options = profile.options ?? {}
    if (typeof options.host !== 'string' || !options.host) {
        return undefined
    }
    let host = options.host
    if (typeof options.user === 'string' && options.user) {
        host = `${options.user}@${host}`
    }
    const defaultPort = { ssh: 22, telnet: 23 }[profile.type]
    if (typeof options.port === 'number' && options.port !== defaultPort) {
        host += `:${options.port}`
    }
    return host
}

function firstLine (text: string): string {
    const line = text.trim().split(/\r?\n/)[0].trim()
    return line.length > NOTE_EXCERPT_LENGTH ? line.substring(0, NOTE_EXCERPT_LENGTH - 1) + '…' : line
}

/**
 * What a saved profile is found by, besides its name: host, user, port, group path, tags,
 * note, profile type and the provider's description.
 */
export function profileSearchFields (profile: ProfileLike, meta: ProfileMeta, groupPath: string[], description?: string|null): ProfileSearchFields {
    const options = profile.options ?? {}
    const detail = [
        groupPath.join(' / '),
        ...meta.tags.map(x => `#${x}`),
        firstLine(meta.notes),
    ].filter(x => x).join(' · ')

    const keywords = [
        profile.type,
        ...groupPath,
        ...meta.tags,
        meta.notes,
        description ?? '',
    ]
    for (const key of ['user', 'port']) {
        if (typeof options[key] === 'string' || typeof options[key] === 'number') {
            keywords.push(String(options[key]))
        }
    }

    return {
        host: profileHost(profile),
        detail: detail || undefined,
        keywords: [...new Set(keywords.map(x => x.trim()).filter(x => x))],
    }
}
