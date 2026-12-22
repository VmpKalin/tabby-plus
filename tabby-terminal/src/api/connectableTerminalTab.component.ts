import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import colors from 'ansi-colors'

import { Injector, Component } from '@angular/core'

import { ConnectableTerminalProfile } from './interfaces'
import { BaseTerminalTabComponent } from './baseTerminalTab.component'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import deepClone from 'clone-deep'
import { GetRecoveryTokenOptions, PartialProfile, Profile, ProfilesService, RecoveryToken } from 'tabby-core'
import { DEFAULT_RECONNECT_POLICY, ReconnectBackoff, ReconnectPolicy, classifyDisconnectedKey } from './reconnectBackoff'

/** Why the tab is not connected, for the status line */
type DisconnectCause = 'lost'|'ended'|'by-hand'|'failed'

/**
 * A class to base your custom connectable terminal tabs on
 */
@Component({ template: '' })
export abstract class ConnectableTerminalTabComponent<P extends ConnectableTerminalProfile> extends BaseTerminalTabComponent<P> {

    protected reconnectOffered = false
    protected isDisconnectedByHand = false

    /**
     * Set by subclasses when initializeSession() fails, so that a failure which
     * retrying cannot fix (wrong password, rejected host key) ends automatic reconnection.
     */
    protected lastConnectFailure: { retryable: boolean }|null = null

    private reconnectBackoff = new ReconnectBackoff()
    /** An automatic reconnect sequence is running: a failed attempt schedules the next one */
    private autoReconnectActive = false
    private connectInProgress = false
    private sessionEndedDuringConnect = false
    /** The current session is being closed only to be replaced by a new one */
    private replacingSession = false
    /** When the connection was lost, kept while reconnect attempts fail */
    private lostAt: string|null = null
    private reconnectTimer: ReturnType<typeof setTimeout>|null = null
    private countdownTimer: ReturnType<typeof setInterval>|null = null
    private statusLineShown = false
    /** The help about typing into a disconnected tab has been shown */
    private keysHelpShown = false
    private disconnectStatus: { cause: DisconnectCause, time: string, attempt: number, retryAt: number|null, gaveUp: boolean }|null = null

    constructor (protected injector: Injector) {
        super(injector)
    }

    ngOnInit (): void {
        this.logger = this.log.create(`${this.profile.type}Tab`)

        super.ngOnInit()
    }

    protected onFrontendReady (): void {
        this.runConnectAttempt().then(() => {
            this.clearServiceMessagesOnConnect()
        })
        super.onFrontendReady()
    }

    /**
    * Initialize Connectable Session.
    * Set reconnectOffered to false
    */
    async initializeSession (): Promise<void> {
        this.reconnectOffered = false
        this.isDisconnectedByHand = false
        this.lastConnectFailure = null
    }

    /**
    * Method called when session is destroyed. Handle the tab behavior on session end for connectable tab
    */
    protected onSessionDestroyed (): void {
        super.onSessionDestroyed()

        if (this.frontend) {
            this.frontend.resetTerminalModes()
            if (this.connectInProgress) {
                // Opened and closed again before initializeSession() returned; handled once it has.
                this.sessionEndedDuringConnect = true
                return
            }
            this.handleSessionEnd()
        }
    }

    /**
     * The policy for automatic reconnection. The base implementation reconnects
     * only for profiles whose "when session ends" behaviour is "reconnect".
     */
    protected getReconnectPolicy (): ReconnectPolicy {
        return { ...DEFAULT_RECONNECT_POLICY, auto: this.profile.behaviorOnSessionEnd === 'reconnect' }
    }

    /**
     * True when the session that just ended was cut off rather than ended by the user
     * or the remote side on purpose. Only those are reconnected automatically.
     */
    protected wasSessionLostUnexpectedly (): boolean {
        return !this.isSessionExplicitlyTerminated()
    }

    /** What the status line calls the other end */
    protected getReconnectTargetName (): string {
        return this.profile.name
    }

    private handleSessionEnd (): void {
        this.reconnectBackoff.onDisconnected(Date.now(), this.getReconnectPolicy())
        if (this.isDisconnectedByHand) {
            this.enterDisconnectedState('by-hand', false)
            return
        }
        if (this.profile.behaviorOnSessionEnd !== 'keep' && this.shouldTabBeDestroyedOnSessionClose()) {
            // The tab is closing (see onSessionClosed)
            return
        }
        const lost = this.wasSessionLostUnexpectedly()
        this.enterDisconnectedState(lost ? 'lost' : 'ended', lost && this.getReconnectPolicy().auto)
    }

    private enterDisconnectedState (cause: DisconnectCause, auto: boolean): void {
        this.clearReconnectTimers()
        this.reconnectOffered = true
        this.autoReconnectActive = auto
        let time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        if (cause === 'failed' && this.lostAt !== null) {
            // Still the same outage: keep saying when the connection went away.
            cause = 'lost'
            time = this.lostAt
        } else {
            this.lostAt = cause === 'lost' ? time : null
        }
        const status = {
            cause,
            time,
            attempt: 0,
            retryAt: null as number|null,
            gaveUp: false,
        }
        this.disconnectStatus = status

        if (auto) {
            const next = this.reconnectBackoff.next(this.getReconnectPolicy())
            if (next) {
                status.attempt = next.attempt
                status.retryAt = Date.now() + next.delayMs
                this.reconnectTimer = setTimeout(() => {
                    this.reconnectTimer = null
                    this.startReconnect(true)
                }, next.delayMs)
                // Keeps the countdown in the status line current
                this.countdownTimer = setInterval(() => this.renderDisconnectStatus(), 1000)
            } else {
                this.autoReconnectActive = false
                status.gaveUp = true
            }
        }
        this.renderDisconnectStatus()
    }

    /**
     * Offering reconnection to the user if it hasn't been done yet.
     * Set reconnectOffered to true
     */
    offerReconnection (): void {
        if (!this.reconnectOffered) {
            this.enterDisconnectedState('ended', false)
        }
    }

    /** Stops automatic reconnection; the tab stays disconnected until the user reconnects. */
    cancelAutoReconnect (): void {
        if (!this.disconnectStatus || !this.autoReconnectActive) {
            return
        }
        this.clearReconnectTimers()
        this.autoReconnectActive = false
        this.reconnectBackoff.reset()
        this.disconnectStatus.retryAt = null
        this.renderDisconnectStatus()
    }

    private renderDisconnectStatus (): void {
        const status = this.disconnectStatus
        if (!status || !this.frontend) {
            return
        }
        const params = {
            host: this.getReconnectTargetName(),
            time: status.time,
            attempt: status.attempt,
            attempts: this.reconnectBackoff.attempts,
            seconds: status.retryAt === null ? 0 : Math.max(0, Math.ceil((status.retryAt - Date.now()) / 1000)),
        }
        let text = ''
        if (status.cause === 'failed') {
            text = this.translate.instant(_('Could not connect to {host}'), params)
        } else if (status.cause === 'lost' || status.cause === 'by-hand') {
            text = this.translate.instant(_('Disconnected from {host} at {time}'), params)
        } else {
            text = this.translate.instant(_('Session on {host} ended at {time}'), params)
        }
        text += ' — '
        if (status.retryAt !== null) {
            text += this.translate.instant(_('reconnecting in {seconds} s (attempt {attempt}). Press R to reconnect now, Ctrl+C to cancel'), params)
        } else if (status.gaveUp) {
            text += this.translate.instant(_('gave up after {attempts} attempts. Press R to reconnect'), params)
        } else if (status.cause === 'failed') {
            text += this.translate.instant(_('press R to retry'))
        } else {
            text += this.translate.instant(_('press R to reconnect'))
        }
        text += this.getDisconnectedKeysHint()

        // The line is redrawn in place for the countdown. Auto-wrap is switched off while it is
        // written, so on a narrow terminal it is cut off instead of spilling into a second row.
        const prefix = this.statusLineShown ? '\r\x1b[2K' : '\r\n'
        this.statusLineShown = true
        this.write(`${prefix}\x1b[?7l${colors.black.bgYellow(' ! ')} ${text}\x1b[?7h`)
    }

    private leaveDisconnectedState (): void {
        this.clearReconnectTimers()
        this.disconnectStatus = null
        if (this.statusLineShown) {
            this.statusLineShown = false
            if (this.frontend) {
                this.write('\r\n')
            }
        }
    }

    private clearReconnectTimers (): void {
        if (this.reconnectTimer !== null) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }
        if (this.countdownTimer !== null) {
            clearInterval(this.countdownTimer)
            this.countdownTimer = null
        }
    }

    /**
     * While disconnected, keys drive the reconnect prompt instead of going to a session:
     * R or Enter reconnects, Ctrl+C or Esc stops automatic reconnection.
     */
    sendInput (data: string|Buffer): void {
        if (this.disconnectStatus && !this.connectInProgress && !this.session?.open) {
            const action = classifyDisconnectedKey(data)
            if (action === 'reconnect') {
                this.startReconnect(this.autoReconnectActive)
            } else if (action === 'cancel') {
                this.cancelAutoReconnect()
            } else if (action === 'close') {
                this.destroy()
            } else if (action === 'edit') {
                this.editConnection()
            } else if (action === 'local') {
                this.replaceWithLocalTerminal()
            } else if (action === 'other') {
                this.showDisconnectedKeysHelp()
            }
            return
        }
        super.sendInput(data)
    }

    /** The keys that leave the disconnected state, appended to the status line */
    private getDisconnectedKeysHint (): string {
        const keys = [
            this.findEditableProfile() ? this.translate.instant(_('E to edit the connection')) : null,
            this.translate.instant(_('L for a local terminal')),
            this.translate.instant(_('Q to close the tab')),
        ].filter(x => x)
        return `. ${keys.join(', ')}`
    }

    /** Typed into a tab with no session: say once, on a line of its own, why nothing happens */
    private showDisconnectedKeysHelp (): void {
        if (this.keysHelpShown || !this.frontend) {
            return
        }
        this.keysHelpShown = true
        const text = this.translate.instant(_('This tab is not connected, so commands cannot run here. Use the keys on the line below.'))
        // Written above the status line, which is then drawn again below it
        this.write(`\r\x1b[2K${colors.gray(text)}`)
        this.statusLineShown = false
        this.renderDisconnectStatus()
    }

    /** The profile as saved in the configuration, or null when it is built in, imported or a template */
    private findEditableProfile (): PartialProfile<Profile>|null {
        const id = this.profile.id
        if (!id) {
            return null
        }
        return (this.config.store.profiles as PartialProfile<Profile>[]).find(x => x.id === id) ?? null
    }

    /** Opens the profile editor; once saved, connects again with the new settings */
    private async editConnection (): Promise<void> {
        const saved = this.findEditableProfile()
        const profiles = this.injector.get(ProfilesService)
        const provider = saved ? profiles.providerForProfile(saved) : null
        if (!saved || !provider) {
            this.notifications.info(this.translate.instant(_('This connection is not a saved profile and cannot be edited here')))
            return
        }
        const { EditProfileModalComponent } = window['nodeRequire']('tabby-settings')
        const modal = this.injector.get(NgbModal).open(EditProfileModalComponent, { size: 'lg' })
        modal.componentInstance.partialProfile = deepClone({ ...saved })
        modal.componentInstance.profileProvider = provider
        const result = await modal.result.catch(() => null)
        if (!result) {
            return
        }
        result.type = provider.id
        await profiles.writeProfile(result)
        await this.config.save()
        if (this.disconnectStatus && !this.session?.open) {
            await this.startReconnect(false)
        }
    }

    /** Opens the default local terminal and closes this tab (only this pane, when it is in a split) */
    private async replaceWithLocalTerminal (): Promise<void> {
        await this.commands.run('local:new-tab', {})
        this.destroy()
    }

    /**
     * Return true if tab should be destroyed on session closed.
     */
    protected shouldTabBeDestroyedOnSessionClose (): boolean {
        if (this.isDisconnectedByHand || this.replacingSession) {
            return false
        }
        return super.shouldTabBeDestroyedOnSessionClose()
    }

    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<RecoveryToken> {
        return {
            type: `app:${this.profile.type}-tab`,
            profile: this.profile,
            savedState: options?.includeState && this.frontend?.saveState(),
        }
    }

    async disconnect (): Promise<void> {
        this.isDisconnectedByHand = true
        if (!this.session?.open && this.disconnectStatus) {
            // Already disconnected: "Disconnect" then means "stop trying"
            this.cancelAutoReconnect()
        }
        await this.session?.destroy()
    }

    /** Reconnects now. Requested by the user: a failure does not start automatic retries. */
    async reconnect (): Promise<void> {
        await this.startReconnect(false)
    }

    private async startReconnect (keepAutoReconnect: boolean): Promise<void> {
        if (this.connectInProgress) {
            return
        }
        // Set before the old session is destroyed, so that its end is not treated as a new disconnect.
        this.connectInProgress = true
        this.autoReconnectActive = keepAutoReconnect
        this.leaveDisconnectedState()
        this.replacingSession = true
        try {
            await this.session?.destroy()
        } catch (error) {
            this.logger.warn('Could not close the previous session', error)
        } finally {
            this.replacingSession = false
        }
        if (!this.frontend) {
            this.connectInProgress = false
            return
        }
        this.frontend.resetTerminalModes()
        this.profile = this.injector.get(ProfilesService).refreshConfigProxyForProfile(this.profile)
        await this.runConnectAttempt()
        this.clearServiceMessagesOnConnect()
        this.session?.releaseInitialDataBuffer()
    }

    private async runConnectAttempt (): Promise<void> {
        this.connectInProgress = true
        this.sessionEndedDuringConnect = false
        try {
            await this.initializeSession()
        } catch (error) {
            this.logger.warn('Session initialization failed', error)
        } finally {
            this.connectInProgress = false
        }
        if (!this.frontend) {
            // The tab was closed while connecting
            return
        }
        if (this.session?.open) {
            this.reconnectBackoff.onConnected(Date.now())
            this.autoReconnectActive = false
            this.lostAt = null
            return
        }
        // Set from onSessionDestroyed() while initializeSession() was running
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (this.sessionEndedDuringConnect) {
            this.reconnectBackoff.onConnected(Date.now())
            this.handleSessionEnd()
            return
        }
        // Never retry on our own what only the user can fix.
        const retryable = this.lastConnectFailure?.retryable ?? true
        this.enterDisconnectedState('failed', this.autoReconnectActive && retryable && this.getReconnectPolicy().auto)
    }

    /** @hidden */
    ngOnDestroy (): void {
        this.clearReconnectTimers()
        super.ngOnDestroy()
    }

    async destroy (): Promise<void> {
        this.clearReconnectTimers()
        this.disconnectStatus = null
        await super.destroy()
    }

    private clearServiceMessagesOnConnect (): void {
        if (this.profile.clearServiceMessagesOnConnect && this.session?.open) {
            this.frontend?.clear()
        }
    }

}
