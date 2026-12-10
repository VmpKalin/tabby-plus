/**
 * Helpers for tab recovery tokens (see tabby-core `RecoveryToken`), the format both parked
 * tabs and saved workspaces are stored in. Pure: no Angular or tabby-* imports.
 */

export interface TokenLike {
    [key: string]: any
    type: string
}

export const SPLIT_TOKEN_TYPE = 'app:split-tab'

/** Extra field on a pane token: text typed into the shell once the pane has started */
export const COMMAND_KEY = 'workspaceCommand'

/**
 * Property names that may carry credentials. Tokens are snapshots of whole profiles, and a
 * profile can have a hand-written `password`, or secrets in its environment variables.
 */
const SECRET_KEY = /pass(word|phrase|wd)|secret|credential|api[-_]?key|token|totp|^otp$/i

/** Login scripts can type passwords, so they are never copied out of a profile */
const DROPPED_OPTION_KEYS = ['scripts', 'restoreFromPTYID']

function omit (value: Record<string, any>, keys: string[]): Record<string, any> {
    const result: Record<string, any> = {}
    for (const [key, child] of Object.entries(value)) {
        if (!keys.includes(key)) {
            result[key] = child
        }
    }
    return result
}

export function isPlainObject (value: unknown): value is Record<string, any> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isToken (value: unknown): value is TokenLike {
    return isPlainObject(value) && typeof value.type === 'string' && value.type.length > 0
}

export function isSplitToken (token: TokenLike): boolean {
    return token.type === SPLIT_TOKEN_TYPE
}

export function cloneJSON<T> (value: T): T {
    // Tokens hold ConfigProxy objects whose values sit behind getters; going through JSON
    // flattens them the same way core does when it writes `tabsRecovery`
    return JSON.parse(JSON.stringify(value))
}

/**
 * Leaf (pane) tokens in the order of `SplitTabComponent.getAllTabs()`.
 * Panes that could not be serialised are kept as `null` so that indexes still line up
 * with the live panes.
 */
export function collectLeaves (token: TokenLike|null): (TokenLike|null)[] {
    if (!token) {
        return [null]
    }
    if (!isSplitToken(token)) {
        return [token]
    }
    const leaves: (TokenLike|null)[] = []
    for (const child of Array.isArray(token.children) ? token.children : []) {
        leaves.push(...collectLeaves(isToken(child) ? child : null))
    }
    return leaves
}

export function stripSecrets<T> (value: T): T {
    if (Array.isArray(value)) {
        return value.map(x => stripSecrets(x)) as any
    }
    if (!isPlainObject(value)) {
        return value
    }
    const result: Record<string, any> = {}
    for (const [key, child] of Object.entries(value)) {
        if (SECRET_KEY.test(key)) {
            continue
        }
        result[key] = stripSecrets(child)
    }
    return result as T
}

function sanitizeLeaf (token: TokenLike): TokenLike {
    let leaf = stripSecrets(omit(token, ['savedState'])) as TokenLike
    if (isPlainObject(leaf.profile) && isPlainObject(leaf.profile.options)) {
        leaf.profile.options = omit(leaf.profile.options, DROPPED_OPTION_KEYS)
    }
    const command: unknown = leaf[COMMAND_KEY]
    if (typeof command !== 'string' || !command.trim()) {
        leaf = omit(leaf, [COMMAND_KEY]) as TokenLike
    }
    return leaf
}

function sanitizeCloned (token: TokenLike): TokenLike|null {
    if (!isSplitToken(token)) {
        return sanitizeLeaf(token)
    }
    const sourceChildren: unknown[] = Array.isArray(token.children) ? token.children : []
    const sourceRatios: unknown[] = Array.isArray(token.ratios) ? token.ratios : []
    const children: TokenLike[] = []
    const ratios: number[] = []
    sourceChildren.forEach((child, index) => {
        const clean = isToken(child) ? sanitizeCloned(child) : null
        if (!clean) {
            return
        }
        const ratio = sourceRatios[index]
        children.push(clean)
        ratios.push(typeof ratio === 'number' && isFinite(ratio) && ratio > 0 ? ratio : 1)
    })
    if (!children.length) {
        return null
    }
    const total = ratios.reduce((a, b) => a + b, 0)
    return {
        ...stripSecrets(omit(token, ['savedState'])),
        type: SPLIT_TOKEN_TYPE,
        orientation: token.orientation === 'v' ? 'v' : 'h',
        children,
        ratios: ratios.map(x => x / total),
    }
}

/**
 * Makes a token safe to keep in the config file: a plain JSON copy without saved terminal
 * contents, without anything that looks like a credential, and without panes that have
 * no token. Returns `null` when nothing restorable is left.
 */
export function sanitizeToken (raw: unknown): TokenLike|null {
    if (!isToken(raw)) {
        return null
    }
    try {
        return sanitizeCloned(cloneJSON(raw))
    } catch {
        return null
    }
}

export type PaneKind = 'local'|'ssh'|'other'

export interface PaneDescription {
    kind: PaneKind
    title: string
    profileName?: string
    host?: string
    cwd?: string
    command?: string
    /** Whether a start-up command can be typed into this pane */
    acceptsCommand: boolean
}

function nonEmptyString (value: unknown): string|undefined {
    return typeof value === 'string' && value.trim() ? value : undefined
}

export function describeLeaf (leaf: TokenLike): PaneDescription {
    const profile = isPlainObject(leaf.profile) ? leaf.profile : null
    const options = profile && isPlainObject(profile.options) ? profile.options : {}
    let kind: PaneKind = 'other'
    if (leaf.type === 'app:local-tab') {
        kind = 'local'
    } else if (leaf.type === 'app:ssh-tab') {
        kind = 'ssh'
    }

    let host: string|undefined = undefined
    const hostName = nonEmptyString(options.host)
    if (kind !== 'local' && hostName) {
        const user = nonEmptyString(options.user)
        host = user ? `${user}@${hostName}` : hostName
        if (typeof options.port === 'number' && options.port !== 22 && kind === 'ssh') {
            host += `:${options.port}`
        }
    }

    const profileName = nonEmptyString(profile?.name)
    return {
        kind,
        title: nonEmptyString(leaf.tabCustomTitle) ?? nonEmptyString(leaf.tabTitle) ?? profileName ?? host ?? leaf.type,
        profileName,
        host,
        cwd: nonEmptyString(options.cwd),
        command: nonEmptyString(leaf[COMMAND_KEY]),
        // Every profile-backed tab in Tabby is a terminal; other tab types have no shell to type into
        acceptsCommand: !!profile,
    }
}

export interface TokenDescription {
    title: string
    host?: string
    cwd?: string
    paneCount: number
}

/** Summary of a top-level tab token for lists: its title and the first host / folder in it */
export function describeToken (token: TokenLike): TokenDescription {
    const panes = collectLeaves(token).filter((x): x is TokenLike => !!x).map(describeLeaf)
    const paneTitles = [...new Set(panes.map(x => x.title))].join(' | ')
    return {
        title: nonEmptyString(token.tabCustomTitle) ?? nonEmptyString(token.tabTitle) ?? (paneTitles || token.type),
        host: panes.find(x => x.host)?.host,
        cwd: panes.find(x => x.cwd)?.cwd,
        paneCount: panes.length,
    }
}

/**
 * Replaces each pane's profile snapshot with the current profile of the same id, when it
 * still exists, so that later edits to a host (address, auth, colours) apply to saved
 * workspaces. The saved working directory is kept. Returns a copy.
 */
export function resolveProfiles (token: TokenLike, lookup: (id: string) => Record<string, any>|null|undefined): TokenLike {
    const result = cloneJSON(token)
    for (const leaf of collectLeaves(result)) {
        if (!leaf || !isPlainObject(leaf.profile)) {
            continue
        }
        const id = nonEmptyString(leaf.profile.id)
        const current = id ? lookup(id) : null
        if (!current || current.type !== leaf.profile.type) {
            continue
        }
        const live = cloneJSON(current)
        const savedCwd = nonEmptyString(leaf.profile.options?.cwd)
        leaf.profile = {
            ...live,
            options: {
                ...isPlainObject(live.options) ? live.options : {},
                ...savedCwd ? { cwd: savedCwd } : {},
            },
        }
    }
    return result
}

/** Sets or clears the start-up command of the n-th pane (in `collectLeaves` order). Returns a copy. */
export function setPaneCommand (token: TokenLike, paneIndex: number, command: string): TokenLike {
    const result = cloneJSON(token)
    const leaf = collectLeaves(result)[paneIndex]
    if (leaf) {
        // An empty string is dropped again by sanitizeToken; JSON has no "absent" to assign
        leaf[COMMAND_KEY] = command.trim() ? command : ''
    }
    return sanitizeToken(result) ?? result
}
