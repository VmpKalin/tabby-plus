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
const SCRIPT_OPTION_KEYS = ['scripts']
const DROPPED_OPTION_KEYS = [...SCRIPT_OPTION_KEYS, 'restoreFromPTYID']

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/

/**
 * A working directory is reported by whatever runs in the terminal (and for SSH by the remote
 * side), and ends up in a `cd` typed into a shell. One with a line break or an escape sequence
 * in it is not a path anybody meant to save.
 */
export function isUsableCwd (value: unknown): value is string {
    return typeof value === 'string' && !!value.trim() && !CONTROL_CHARACTERS.test(value)
}

function omit (value: Record<string, any>, keys: string[]): Record<string, any> {
    const result: Record<string, any> = {}
    for (const [key, child] of Object.entries(value)) {
        if (!keys.includes(key)) {
            result[key] = child
        }
    }
    return result
}

function nonEmptyString (value: unknown): string|undefined {
    return typeof value === 'string' && value.trim() ? value : undefined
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

function sanitizeLeaf (token: TokenLike, parked: boolean): TokenLike {
    let leaf = stripSecrets(omit(token, ['savedState'])) as TokenLike
    if (parked && 'savedState' in token) {
        // Terminal contents, kept as they are: a parked tab comes back with its screen
        leaf.savedState = token.savedState
    }
    if (isPlainObject(leaf.profile) && isPlainObject(leaf.profile.options)) {
        leaf.profile.options = omit(leaf.profile.options, parked ? SCRIPT_OPTION_KEYS : DROPPED_OPTION_KEYS)
        if (typeof leaf.profile.options.cwd === 'string' && CONTROL_CHARACTERS.test(leaf.profile.options.cwd)) {
            leaf.profile.options = omit(leaf.profile.options, ['cwd'])
        }
    }
    const command: unknown = leaf[COMMAND_KEY]
    if (typeof command !== 'string' || !command.trim()) {
        leaf = omit(leaf, [COMMAND_KEY]) as TokenLike
    }
    return leaf
}

function sanitizeCloned (token: TokenLike, parked = false): TokenLike|null {
    if (!isSplitToken(token)) {
        return sanitizeLeaf(token, parked)
    }
    const sourceChildren: unknown[] = Array.isArray(token.children) ? token.children : []
    const sourceRatios: unknown[] = Array.isArray(token.ratios) ? token.ratios : []
    const children: TokenLike[] = []
    const ratios: number[] = []
    sourceChildren.forEach((child, index) => {
        const clean = isToken(child) ? sanitizeCloned(child, parked) : null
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

/**
 * The same for a parked tab, which is kept in the window's local storage: credentials, login
 * scripts and unusable working directories go, but the terminal contents and the id of the
 * still-running shell stay, since bringing those back is the point of parking.
 * What is removed here is filled in again from the current profile by restoreStripped().
 */
export function sanitizeParkedToken (raw: unknown): TokenLike|null {
    if (!isToken(raw)) {
        return null
    }
    try {
        return sanitizeCloned(cloneJSON(raw), true)
    } catch {
        return null
    }
}

function fillStripped (snapshot: any, live: any, keys: string[]): any {
    if (Array.isArray(snapshot) && Array.isArray(live) && snapshot.length === live.length) {
        return snapshot.map((x, i) => fillStripped(x, live[i], []))
    }
    if (!isPlainObject(snapshot) || !isPlainObject(live)) {
        return snapshot
    }
    const result: Record<string, any> = {}
    for (const [key, child] of Object.entries(snapshot)) {
        result[key] = fillStripped(child, live[key], [])
    }
    for (const [key, child] of Object.entries(live)) {
        if (!(key in snapshot) && (SECRET_KEY.test(key) || keys.includes(key))) {
            result[key] = cloneJSON(child)
        }
    }
    return result
}

/**
 * Gives a stored pane back what sanitizeParkedToken() took out of its profile snapshot (inline
 * password, secrets among the environment variables, login scripts), from the profile of the
 * same id as it is now. Everything else stays as the tab had it. Returns a copy.
 */
export function restoreStripped (token: TokenLike, lookup: (id: string) => Record<string, any>|null|undefined): TokenLike {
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
        leaf.profile = {
            ...fillStripped(omit(leaf.profile, ['options']), omit(live, ['options']), []),
            options: fillStripped(
                isPlainObject(leaf.profile.options) ? leaf.profile.options : {},
                isPlainObject(live.options) ? live.options : {},
                SCRIPT_OPTION_KEYS,
            ),
        }
    }
    return result
}

/**
 * Whether the pane's shell is a tmux client: an SSH profile with a tmux session set, or a local
 * tab that runs `tmux` (directly or through wsl.exe). Text typed into such a pane goes to
 * whatever program is in front in that session, not to a fresh prompt.
 */
export function attachesTmux (profile: unknown): boolean {
    if (!isPlainObject(profile) || !isPlainObject(profile.options)) {
        return false
    }
    const options = profile.options
    if (typeof options.tmuxSession === 'string') {
        return true
    }
    const isTmux = (x: unknown) => typeof x === 'string' && /(^|[\\/])tmux(\.exe)?$/i.test(x.trim())
    return isTmux(options.command) || Array.isArray(options.args) && options.args.some(isTmux)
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
    /** The pane attaches to a tmux session, which is why it takes no start-up command */
    tmux: boolean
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
    const tmux = attachesTmux(profile)
    return {
        kind,
        title: nonEmptyString(leaf.tabCustomTitle) ?? nonEmptyString(leaf.tabTitle) ?? profileName ?? host ?? leaf.type,
        profileName,
        host,
        cwd: isUsableCwd(options.cwd) ? options.cwd : undefined,
        command: nonEmptyString(leaf[COMMAND_KEY]),
        // Every profile-backed tab in Tabby is a terminal; other tab types have no shell to type into
        acceptsCommand: !!profile && !tmux,
        tmux,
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
        const savedCwd = isUsableCwd(leaf.profile.options?.cwd) ? leaf.profile.options.cwd : undefined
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
