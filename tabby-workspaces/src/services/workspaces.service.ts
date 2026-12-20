import { randomUUID } from 'crypto'
import { Injectable } from '@angular/core'
import { Observable, Subject, Subscription } from 'rxjs'
import { AppService, BaseTabComponent, ConfigService, NotificationsService, ProfilesService, SplitTabComponent, TabRecoveryService, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { StartupWatch, commandForDisplay, decideStartup, isUserInput } from '../model/startup'
import { COMMAND_KEY, TokenLike, attachesTmux, cloneJSON, collectLeaves, resolveProfiles, sanitizeToken } from '../model/tokens'
import { RenameError, SavedWorkspace, createWorkspace, overwriteWorkspace, parseWorkspaces, removeWorkspace, renameWorkspace, upsertWorkspace } from '../model/workspaces'
import { ParkedTabsService } from './parkedTabs.service'
import { waitUntilStarted } from './tabStart'

export type CaptureScope = 'all'|'current'

export interface CaptureResult {
    tabs: TokenLike[]
    /** Tabs that cannot be saved because their type has no recovery support (e.g. Settings) */
    skipped: number
}

@Injectable({ providedIn: 'root' })
export class WorkspacesService {
    get changed$ (): Observable<void> { return this.changed }

    private changed = new Subject<void>()
    private cache: SavedWorkspace[]|null = null
    private openTabs = new Map<string, BaseTabComponent[]>()

    constructor (
        private app: AppService,
        private config: ConfigService,
        private tabRecovery: TabRecoveryService,
        private profiles: ProfilesService,
        private parked: ParkedTabsService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        config.changed$.subscribe(() => {
            this.cache = null
            this.changed.next()
        })
    }

    list (): SavedWorkspace[] {
        this.cache ??= parseWorkspaces(this.config.store.workspaces?.saved)
        return this.cache
    }

    get (id: string): SavedWorkspace|null {
        return this.list().find(x => x.id === id) ?? null
    }

    isOpen (id: string): boolean {
        return !!this.openTabs.get(id)?.length
    }

    /** Collects the tokens of the open tabs (parked tabs are not part of a workspace) */
    async capture (scope: CaptureScope, withCommands: boolean): Promise<CaptureResult> {
        let source = this.app.tabs
        if (scope === 'current') {
            source = this.app.activeTab ? [this.app.activeTab] : []
        }
        const result: CaptureResult = { tabs: [], skipped: 0 }
        for (const tab of source) {
            const raw = await this.tabRecovery.getFullRecoveryToken(tab, { includeState: false })
            if (!raw) {
                result.skipped++
                continue
            }
            const token = cloneJSON(raw) as TokenLike
            if (withCommands) {
                await this.captureCommands(tab, token)
            }
            const clean = sanitizeToken(token)
            if (clean) {
                result.tabs.push(clean)
            } else {
                result.skipped++
            }
        }
        return result
    }

    /** Builds a workspace from captured tabs without storing it yet */
    build (name: string, tabs: TokenLike[]): SavedWorkspace|null {
        return createWorkspace(randomUUID(), name, tabs, Date.now())
    }

    async save (workspace: SavedWorkspace): Promise<void> {
        await this.write(upsertWorkspace(this.list(), { ...workspace, updatedAt: Date.now() }))
    }

    async rename (id: string, name: string): Promise<RenameError|null> {
        const result = renameWorkspace(this.list(), id, name, Date.now())
        if (result.error) {
            return result.error
        }
        await this.write(result.list)
        return null
    }

    async overwrite (id: string, tabs: TokenLike[]): Promise<void> {
        await this.write(overwriteWorkspace(this.list(), id, tabs, Date.now()))
    }

    async delete (id: string): Promise<void> {
        this.openTabs.delete(id)
        await this.write(removeWorkspace(this.list(), id))
    }

    /** Focuses the workspace if tabs opened from it are still around, opens it otherwise */
    async activate (id: string): Promise<void> {
        for (const tab of this.openTabs.get(id) ?? []) {
            if (this.app.tabs.includes(tab)) {
                this.app.selectTab(tab)
                return
            }
            const parkedID = this.parked.idOf(tab)
            if (parkedID) {
                await this.parked.unpark(parkedID)
                return
            }
        }
        await this.open(id)
    }

    /** Opens every tab of the workspace, even if it is open already */
    async open (id: string): Promise<void> {
        const workspace = this.get(id)
        if (!workspace) {
            return
        }
        const profiles = await this.profiles.getProfiles()
        const lookup = (profileID: string) => profiles.find(x => x.id === profileID)

        const opened: BaseTabComponent[] = []
        let failed = 0
        for (const token of workspace.tabs) {
            const params = await this.tabRecovery.recoverTab(resolveProfiles(token, lookup))
            if (!params) {
                failed++
                continue
            }
            const tab = this.app.openNewTabRaw(params)
            if (tab.pinned) {
                // New tabs land at the end, pinned ones belong with the other pinned tabs
                this.app.moveTabToIndex(tab, this.app.getPinnedTabCount() - 1)
            }
            opened.push(tab)
            this.track(id, tab)
            this.runCommands(tab, token)
            if (workspace.tabs.length > 1) {
                // The next tab takes the selection away; without this the tab would not
                // start its shells (or its commands) until it is looked at
                await waitUntilStarted(tab)
            }
        }
        const first = opened.find(x => this.app.tabs.includes(x))
        if (first) {
            this.app.selectTab(first)
        }
        if (failed) {
            this.notifications.error(
                this.translate.instant('Some tabs of the workspace could not be opened'),
                this.translate.instant('The plugin that provides them may be disabled'),
            )
        }
    }

    private async write (list: SavedWorkspace[]): Promise<void> {
        this.config.store.workspaces.saved = cloneJSON(list)
        this.cache = null
        await this.config.save()
        this.changed.next()
    }

    private track (id: string, tab: BaseTabComponent): void {
        this.openTabs.set(id, [...this.openTabs.get(id) ?? [], tab])
        tab.destroyed$.subscribe(() => {
            const remaining = (this.openTabs.get(id) ?? []).filter(x => x !== tab)
            if (remaining.length) {
                this.openTabs.set(id, remaining)
            } else {
                this.openTabs.delete(id)
            }
            this.changed.next()
        })
    }

    private getPanes (tab: BaseTabComponent): BaseTabComponent[] {
        return tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab]
    }

    /**
     * Pre-fills the start-up command of local panes with what is running in them now.
     * Only the process *name* is available (no arguments, and nothing at all for remote
     * shells), so this is a starting point for the owner to edit, not a faithful record.
     */
    private async captureCommands (tab: BaseTabComponent, token: TokenLike): Promise<void> {
        const panes = this.getPanes(tab)
        const leaves = collectLeaves(token)
        if (panes.length !== leaves.length) {
            return
        }
        for (let i = 0; i < panes.length; i++) {
            const leaf = leaves[i]
            if (leaf?.type !== 'app:local-tab') {
                continue
            }
            const running = await panes[i].getCurrentProcess().catch(() => null)
            if (running?.name) {
                leaf[COMMAND_KEY] = running.name
            }
        }
    }

    private async runCommands (tab: BaseTabComponent, token: TokenLike): Promise<void> {
        const leaves = collectLeaves(token)
        if (!leaves.some(x => x?.[COMMAND_KEY])) {
            return
        }
        if (tab instanceof SplitTabComponent) {
            // Panes are created asynchronously while the split tab restores its layout
            await tab.initialized$.toPromise()
        }
        const panes = this.getPanes(tab)
        if (panes.length !== leaves.length) {
            // A pane failed to restore, so positions no longer say which command goes where
            return
        }
        panes.forEach((pane, index) => {
            const command = leaves[index]?.[COMMAND_KEY]
            // Not into a tmux client: the text would go to whatever runs in the attached session.
            // Checked on the profile the pane really got, which can differ from the saved one.
            if (typeof command === 'string' && command.trim() && pane instanceof BaseTerminalTabComponent && !attachesTmux(pane.profile)) {
                this.typeWhenReady(pane, command)
            }
        })
    }

    /**
     * Types the command once the pane's shell is there. There is no "prompt is ready"
     * signal, so wait until the session is open and its output has settled - see
     * decideStartup() for when that is, and for when the command is not typed at all.
     */
    private typeWhenReady (pane: BaseTerminalTabComponent<any>, command: string): void {
        const watch: StartupWatch = { since: Date.now(), startedAt: null, openSince: null, lastOutput: null, userInput: false }

        const subscription = pane.output$.subscribe(() => {
            watch.lastOutput = Date.now()
        })
        let inputSubscription: Subscription|null = null
        let timer: any = null
        const stop = () => {
            clearInterval(timer)
            subscription.unsubscribe()
            inputSubscription?.unsubscribe()
        }
        timer = setInterval(() => {
            const now = Date.now()
            if (!inputSubscription && pane.frontend) {
                // Keys only: text pasted or sent by another plugin does not pass through here
                inputSubscription = pane.frontend.input$.subscribe(data => {
                    if (isUserInput(data.toString('binary'))) {
                        watch.userInput = true
                    }
                })
            }
            if (pane.session) {
                watch.startedAt ??= now
                if (pane.session.open) {
                    watch.openSince ??= now
                } else {
                    watch.openSince = null
                    watch.lastOutput = null
                }
            }
            const decision = decideStartup(watch, now)
            if (decision === 'wait') {
                return
            }
            stop()
            if (decision === 'type') {
                pane.sendInput(command + '\r')
            } else {
                this.notifications.info(
                    this.translate.instant(decision === 'user-input'
                        ? 'Start-up command not typed: you were already typing in "{title}"'
                        : 'Start-up command not typed: "{title}" was not ready in time', { title: pane.title }),
                    commandForDisplay(command),
                )
            }
        }, 200)
        pane.destroyed$.subscribe(stop)
    }
}
