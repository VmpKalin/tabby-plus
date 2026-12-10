import * as russh from 'russh'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import colors from 'ansi-colors'
import { Component, Injector, HostListener } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { GetRecoveryTokenOptions, Platform, ProfilesService, RecoveryToken } from 'tabby-core'
import { BaseTerminalTabComponent, ConnectableTerminalTabComponent, ReconnectPolicy, normalizeReconnectPolicy } from 'tabby-terminal'
import { SSHService } from '../services/ssh.service'
import { KeyboardInteractivePrompt, SSHSession } from '../session/ssh'
import { SSHPortForwardingModalComponent } from './sshPortForwardingModal.component'
import { SSHProfile } from '../api'
import { SSHShellSession } from '../session/shell'
import { SSHMultiplexerService } from '../services/sshMultiplexer.service'
import { describeSSHError, shouldRetryWithoutMultiplexing, tagSSHError } from '../session/errors'

/** @hidden */
@Component({
    selector: 'ssh-tab',
    template: `${BaseTerminalTabComponent.template} ${require('./sshTab.component.pug')}`,
    styles: [
        ...BaseTerminalTabComponent.styles,
        require('./sshTab.component.scss'),
    ],
    animations: BaseTerminalTabComponent.animations,
})
export class SSHTabComponent extends ConnectableTerminalTabComponent<SSHProfile> {
    Platform = Platform
    sshSession: SSHSession|null = null
    session: SSHShellSession|null = null
    sftpPanelVisible = false
    sftpPath = '/'
    enableToolbar = true
    activeKIPrompt: KeyboardInteractivePrompt|null = null
    /** The current connect attempt used a connection that was already open (connection sharing) */
    private reusedSharedConnection = false

    constructor (
        injector: Injector,
        public ssh: SSHService,
        private ngbModal: NgbModal,
        private profilesService: ProfilesService,
        private sshMultiplexer: SSHMultiplexerService,
    ) {
        super(injector)
        this.sessionChanged$.subscribe(() => {
            this.activeKIPrompt = null
        })
    }

    ngOnInit (): void {
        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'home':
                    this.sendInput('\x1bOH' )
                    break
                case 'end':
                    this.sendInput('\x1bOF' )
                    break
            }
        })

        super.ngOnInit()
    }

    async setupOneSession (injector: Injector, profile: SSHProfile, multiplex = true): Promise<SSHSession> {
        let session = await this.sshMultiplexer.getSession(profile)
        if (!multiplex || !session || !profile.options.reuseSession) {
            session = new SSHSession(injector, profile)
            const newSession = session

            if (profile.options.jumpHost) {
                const jumpConnection = (await this.profilesService.getProfiles()).find(x => x.id === profile.options.jumpHost)

                if (!jumpConnection) {
                    throw new Error(`${profile.options.host}: jump host "${profile.options.jumpHost}" not found in your config`)
                }

                // The non-multiplexed retry must not pick the same (possibly dead) jump connection from the cache again
                const jumpSession = await this.setupOneSession(
                    this.injector,
                    this.profilesService.getConfigProxyForProfile<SSHProfile>(jumpConnection),
                    multiplex,
                ).catch(err => {
                    // Say which hop of the chain failed (the innermost one keeps its name)
                    throw tagSSHError(err, { hop: jumpConnection.name })
                })

                jumpSession.ref()
                session.willDestroy$.subscribe(() => jumpSession.unref())
                jumpSession.willDestroy$.subscribe(() => {
                    if (newSession.open) {
                        // The tunnel is gone: for this session that is a lost connection, not a clean close
                        newSession.connectionLost = true
                        newSession.destroy()
                    }
                })

                if (!(jumpSession.ssh instanceof russh.AuthenticatedSSHClient)) {
                    throw new Error('Jump session is not authenticated yet somehow')
                }

                try {
                    session.jumpChannel = await jumpSession.ssh.openTCPForwardChannel({
                        addressToConnectTo: profile.options.host,
                        portToConnectTo: profile.options.port ?? 22,
                        originatorAddress: '127.0.0.1',
                        originatorPort: 0,
                    })
                } catch (err) {
                    // Nothing will ever start this session; destroying it releases the jump host.
                    // Not awaited: closing a dead native connection may never report back.
                    newSession.destroy()
                    throw tagSSHError(err, {
                        stage: 'jump-tunnel',
                        hop: jumpConnection.name,
                        host: profile.options.host,
                        port: profile.options.port ?? 22,
                    })
                }
            }
        } else {
            this.reusedSharedConnection = true
        }

        this.attachSessionHandler(session.serviceMessage$, msg => {
            msg = msg.replace(/\n/g, '\r\n      ')
            this.write(`\r${colors.black.bgWhite(' SSH ')} ${msg}\r\n`)
        })

        this.attachSessionHandler(session.willDestroy$, () => {
            this.activeKIPrompt = null
        })

        this.attachSessionHandler(session.keyboardInteractivePrompt$, prompt => {
            this.activeKIPrompt = prompt
            setTimeout(() => {
                this.frontend?.scrollToBottom()
            })
        })

        if (!session.open) {
            this.write('\r\n' + colors.black.bgWhite(' SSH ') + ` Connecting to ${session.profile.name}\r\n`)

            this.startSpinner(this.translate.instant(_('Connecting')))

            try {
                await session.start()
            } catch (err) {
                // A session that failed to start would otherwise keep its jump host referenced forever.
                // Not awaited: closing a dead native connection may never report back.
                session.destroy()
                throw err
            } finally {
                this.stopSpinner()
            }

            this.sshMultiplexer.addSession(session)
        }

        return session
    }

    protected onSessionDestroyed (): void {
        if (this.frontend) {
            // Session was closed abruptly
            const what = this.sshSession?.connectionLost ? 'connection lost' : 'session closed'
            this.write('\r\n' + colors.black.bgWhite(' SSH ') + ` ${this.sshSession?.profile.options.host}: ${what}\r\n`)

            super.onSessionDestroyed()
        }
    }

    private async initializeSessionMaybeMultiplex (multiplex = true): Promise<void> {
        this.sshSession = await this.setupOneSession(this.injector, this.profile, multiplex)
        const session = new SSHShellSession(this.injector, this.sshSession, this.profile)

        this.setSession(session)
        this.attachSessionHandler(session.serviceMessage$, msg => {
            msg = msg.replace(/\n/g, '\r\n      ')
            this.write(`\r${colors.black.bgWhite(' SSH ')} ${msg}\r\n`)
            session.resize(this.size.columns, this.size.rows)
        })

        await session.start()

        this.session?.resize(this.size.columns, this.size.rows)
    }

    async initializeSession (): Promise<void> {
        await super.initializeSession()
        const previousSession = this.sshSession
        this.reusedSharedConnection = false
        try {
            try {
                await this.initializeSessionMaybeMultiplex(true)
            } catch (e) {
                // Only a failure that a stale or saturated shared connection can cause is worth a second
                // attempt on a fresh connection. Anything else (wrong password, rejected host key,
                // unreachable host, cancelled prompt) would fail again and repeat prompts and errors.
                if (!shouldRetryWithoutMultiplexing(describeSSHError(e).kind, this.reusedSharedConnection)) {
                    throw e
                }
                this.logger.warn('Shared connection could not be used, opening a new one', e)
                await this.discardUnopenedSession()
                this.write(`\r${colors.black.bgWhite(' SSH ')} The shared connection could not be used, opening a new one\r\n`)
                await this.initializeSessionMaybeMultiplex(false)
            }
        } catch (e) {
            await this.discardUnopenedSession()
            const friendly = describeSSHError(e, { host: this.profile.options.host, port: this.profile.options.port })
            this.logger.error('SSH session initialization failed', e)
            this.lastConnectFailure = { retryable: friendly.retryable }
            if (!this.frontend) {
                // The tab was closed while connecting
                return
            }
            // Friendly line first, then the hint, then the untouched original text
            let text = colors.black.bgRed(' X ') + ' ' + colors.red(friendly.message) + '\r\n'
            if (friendly.hint) {
                text += '    ' + friendly.hint + '\r\n'
            }
            // A rejected host key was already explained by its dialog: keep that to one line.
            if (friendly.detail && friendly.kind !== 'host-key-rejected') {
                text += '    ' + colors.gray(friendly.detail) + '\r\n'
            }
            this.write('\r' + text)
            return
        }

        // Port forwards added in the Ports panel belong to the old connection; bring them back.
        if (previousSession && previousSession !== this.sshSession) {
            this.sshSession?.restoreForwards(previousSession.takeRestorableForwards())
        }
    }

    /** A shell that was set but never opened still holds a reference to its connection. */
    private async discardUnopenedSession (): Promise<void> {
        const session = this.session
        if (session && !session.open) {
            this.setSession(null)
            await session.destroy()
        }
    }

    protected getReconnectPolicy (): ReconnectPolicy {
        const settings = this.config.store.ssh.reconnect
        const behavior = this.profile.behaviorOnSessionEnd
        const auto = behavior === 'reconnect' || !!settings?.auto && behavior === 'auto'
        return normalizeReconnectPolicy(settings, auto)
    }

    protected wasSessionLostUnexpectedly (): boolean {
        // The connection going away is a loss. The shell ending while the connection
        // is still up (exit, logout, the remote command finishing) is a clean end.
        return this.sshSession?.connectionLost ?? false
    }

    protected getReconnectTargetName (): string {
        return this.profile.options.host
    }

    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<RecoveryToken> {
        const token = await super.getRecoveryToken(options)
        if (this.profile.options.rememberCwd) {
            const cwd = await this.session?.getWorkingDirectory() ?? this.profile.options.cwd
            if (cwd) {
                token.profile = {
                    ...token.profile,
                    options: {
                        ...token.profile.options,
                        cwd,
                    },
                }
            }
        }
        return token
    }

    showPortForwarding (): void {
        const modal = this.ngbModal.open(SSHPortForwardingModalComponent).componentInstance as SSHPortForwardingModalComponent
        modal.session = this.sshSession!
    }

    async canClose (): Promise<boolean> {
        if (!this.session?.open) {
            return true
        }
        if (!(this.profile.options.warnOnClose ?? this.config.store.ssh.warnOnClose)) {
            return true
        }
        return (await this.platform.showMessageBox(
            {
                type: 'warning',
                message: this.translate.instant(_('Disconnect from {host}?'), this.profile.options),
                buttons: [
                    this.translate.instant(_('Disconnect')),
                    this.translate.instant(_('Do not close')),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0
    }

    async openSFTP (): Promise<void> {
        this.sftpPath = await this.session?.getWorkingDirectory() ?? this.sftpPath
        setTimeout(() => {
            this.sftpPanelVisible = true
        }, 100)
    }

    @HostListener('click')
    onClick (): void {
        this.sftpPanelVisible = false
    }

    protected isSessionExplicitlyTerminated (): boolean {
        return super.isSessionExplicitlyTerminated() ||
        this.recentInputs.charCodeAt(this.recentInputs.length - 1) === 4 ||
        this.recentInputs.endsWith('exit\r')
    }
}
