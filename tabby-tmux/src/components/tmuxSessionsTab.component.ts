/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { Component, Injector } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { BaseTabComponent, NotificationsService, PlatformService, PromptModalComponent, RecoveryToken, TranslateService } from 'tabby-core'
import { TmuxHostState, TmuxService } from '../services/tmux.service'
import { DEFAULT_TMUX_SESSION_NAME, TmuxSessionInfo, formatAge, isAutoRefreshPaused } from '../tmux'

export const TMUX_SESSIONS_TAB_TOKEN = 'app:tmux-sessions'

/** @hidden */
@Component({
    selector: 'tmux-sessions-tab',
    templateUrl: './tmuxSessionsTab.component.pug',
    styleUrls: ['./tmuxSessionsTab.component.scss'],
})
export class TmuxSessionsTabComponent extends BaseTabComponent {
    states: TmuxHostState[] = []
    /** `hostId/session` of the row a command is running for */
    busy: string | null = null
    private stopWatching: (() => void) | null = null

    constructor (
        public tmux: TmuxService,
        private ngbModal: NgbModal,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        injector: Injector,
    ) {
        super(injector)
        this.setTitle(this.translate.instant(_('tmux sessions')))
        this.icon = 'fas fa-layer-group'
    }

    ngOnInit (): void {
        this.states = this.tmux.getStates()
        this.subscribeUntilDestroyed(this.tmux.changed$, () => {
            this.states = this.tmux.getStates()
        })
        // Coming back to the panel is the moment its content matters
        this.subscribeUntilDestroyed(this.focused$, () => this.tmux.refresh())
        // The periodic refresh only runs while this panel is on screen
        this.subscribeUntilDestroyed(this.visibility$, visible => {
            this.stopWatching?.()
            this.stopWatching = visible ? this.tmux.watch() : null
        })
        this.destroyed$.subscribe(() => {
            this.stopWatching?.()
            this.stopWatching = null
        })
        this.tmux.refresh()
    }

    async getRecoveryToken (): Promise<RecoveryToken> {
        return { type: TMUX_SESSIONS_TAB_TOKEN }
    }

    /** The button: also asks the hosts that are otherwise left alone */
    refresh () {
        this.tmux.refresh({ manual: true })
    }

    isPaused (state: TmuxHostState): boolean {
        return !state.loading && isAutoRefreshPaused(state.host.kind, state.status)
    }

    trackHost (_index: number, state: TmuxHostState): string {
        return state.host.id
    }

    trackSession (_index: number, session: TmuxSessionInfo): string {
        return session.name
    }

    hostIcon (state: TmuxHostState): string {
        return state.host.kind === 'ssh' ? 'fas fa-server' : 'fas fa-desktop'
    }

    isOpenInTab (state: TmuxHostState, session: TmuxSessionInfo): boolean {
        return this.tmux.isAttachedInTab(state.host.id, session.name)
    }

    age (timestamp: number): string {
        return timestamp ? formatAge(timestamp, Date.now()) : ''
    }

    attach (state: TmuxHostState, session: TmuxSessionInfo) {
        return this.run(state, session.name, () => this.tmux.attach(state.host.id, session.name))
    }

    async create (state: TmuxHostState) {
        const name = await this.promptForName(this.translate.instant(_('Name of the new session')), this.suggestName(state))
        if (name === null) {
            return
        }
        await this.run(state, '', async () => {
            const created = await this.tmux.createSession(state.host.id, name)
            await this.tmux.attach(state.host.id, created)
        })
    }

    async rename (state: TmuxHostState, session: TmuxSessionInfo) {
        const name = await this.promptForName(this.translate.instant(_('New name for the session')), session.name)
        if (name === null) {
            return
        }
        await this.run(state, session.name, () => this.tmux.renameSession(state.host.id, session.name, name))
    }

    async kill (state: TmuxHostState, session: TmuxSessionInfo) {
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Kill tmux session "{name}" on {host}?'), { name: session.name, host: state.host.label }),
            detail: this.translate.instant(_('Every program running in its {windows} window(s) will be terminated. This cannot be undone.'), { windows: session.windows }),
            buttons: [
                this.translate.instant(_('Kill session')),
                this.translate.instant(_('Cancel')),
            ],
            defaultId: 1,
            cancelId: 1,
        })
        if (result.response !== 0) {
            return
        }
        await this.run(state, session.name, () => this.tmux.killSession(state.host.id, session.name))
    }

    private suggestName (state: TmuxHostState): string {
        const taken = new Set(state.sessions.map(x => x.name))
        if (!taken.has(DEFAULT_TMUX_SESSION_NAME)) {
            return DEFAULT_TMUX_SESSION_NAME
        }
        for (let i = 2; ; i++) {
            if (!taken.has(`${DEFAULT_TMUX_SESSION_NAME}-${i}`)) {
                return `${DEFAULT_TMUX_SESSION_NAME}-${i}`
            }
        }
    }

    private async promptForName (prompt: string, value: string): Promise<string | null> {
        const modal = this.ngbModal.open(PromptModalComponent)
        modal.componentInstance.prompt = prompt
        modal.componentInstance.value = value
        const result = await modal.result.catch(() => null)
        return typeof result?.value === 'string' && result.value.trim() ? result.value : null
    }

    private async run (state: TmuxHostState, sessionName: string, action: () => Promise<unknown>) {
        this.busy = `${state.host.id}/${sessionName}`
        try {
            await action()
        } catch (error) {
            this.notifications.error(`tmux (${state.host.label}): ${error.message}`)
        } finally {
            this.busy = null
        }
    }
}
