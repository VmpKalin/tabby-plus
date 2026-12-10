import { Observable } from 'rxjs'

/**
 * One row in the global switcher.
 *
 * Items are plain data plus an `activate` callback. They are rebuilt every time the switcher
 * opens, so keep them cheap to create.
 */
export interface SwitcherItem {
    /** Stable and unique across all sources, e.g. `tmux:<profileId>:<session>` */
    id: string

    /**
     * Built-in kinds: `tab`, `pane`, `parked`, `host`, `workspace`, `folder`, `tmux`.
     * Other plugins may use their own; it is shown through `typeLabel`.
     */
    type: string

    /** Short label for the type badge. Defaults to `type`. */
    typeLabel?: string

    /** Main text, the strongest search field */
    title: string

    /** `user@host` or host name, when the item belongs to a remote machine */
    host?: string

    /** Working directory, local or remote */
    cwd?: string

    /** Secondary text: running command, profile name, group path, note excerpt… */
    detail?: string

    /** Extra searchable words that are not displayed: tags, group, user, port */
    keywords?: string[]

    /** Font Awesome classes (e.g. `fas fa-terminal`) or inline SVG, as elsewhere in Tabby */
    icon?: string
    color?: string

    /** Epoch milliseconds of the last output/input/use. Used for display and as a ranking tie-breaker. */
    lastActivity?: number

    /** True when activating switches to something already running rather than opening it */
    isOpen?: boolean

    /** Favourites rank above everything else of the same match quality */
    favorite?: boolean

    /**
     * Id of the profile behind this item, if there is one. Lets the switcher offer
     * "Tags, note & favourite…" on the row.
     */
    profileId?: string

    activate: () => void|Promise<void>

    /**
     * Ctrl/Cmd+Enter: open another instance even when `activate` would switch to a running
     * one. Without it Ctrl/Cmd+Enter is the same as Enter.
     */
    activateNew?: () => void|Promise<void>
}

/**
 * Extension point: contribute rows to the global switcher.
 *
 * Register as a multi-provider:
 * `{ provide: SwitcherSourceProvider, useClass: MySource, multi: true }`
 */
export abstract class SwitcherSourceProvider {
    /**
     * Emits when asynchronously fetched data behind `getItems()` has changed, so an open
     * switcher can refresh. Optional.
     */
    changed$?: Observable<void>

    /**
     * Called synchronously every time the switcher opens; the switcher has a 100 ms budget
     * for all sources together with 50+ tabs open. Return cached data and never block:
     * anything slow (remote `tmux ls`, disk access) must be fetched in the background,
     * kept in a cache and announced through `changed$`.
     */
    abstract getItems (): SwitcherItem[]

    /**
     * Called (not awaited) each time the switcher opens, as a hint to refresh the cache
     * behind `getItems()`. Optional.
     */
    refresh? (): void
}
