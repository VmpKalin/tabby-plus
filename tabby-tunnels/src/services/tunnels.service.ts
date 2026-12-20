import { Injectable, Injector } from '@angular/core'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'
import { Observable, Subject, Subscription } from 'rxjs'
import { ConfigService, NotificationsService, PartialProfile, Profile, ProfilesService, PromptModalComponent, TranslateService } from 'tabby-core'
import { ForwardedPort, KeyboardInteractivePrompt, SSHMultiplexerService, SSHProfile, SSHSession, describeSSHError, formatSSHError } from 'tabby-ssh'

import { TunnelAuthModalComponent } from '../components/tunnelAuthModal.component'
import { formatEndpoint } from '../model/address'
import { waitForForward } from '../model/forwardWait'
import {
    INITIAL_STATE, ReconnectPolicy, TunnelEvent, TunnelState, appendLog, connectionLostFailure, isActive, isRetryableFailure,
    nextTunnelState, normalizeReconnectSettings,
} from '../model/state'
import {
    ForwardSuggestion, Tunnel, bindingsConflict, blockingIssues, connectAddress, fromForwardConfig, newTunnel,
    normalizeTunnel, normalizeTunnels, sameForward, suggestionsFromProfiles, toForwardConfig,
} from '../model/tunnel'

const MAX_JUMP_DEPTH = 10
/** How long a forward the profile starts by itself may take to come up before the tunnel gives up on it */
const FORWARD_START_TIMEOUT_MS = 15000

/** A failure this plugin words itself. Never retried automatically. */
class TunnelError extends Error { }

/** The SSH connection ended underneath the tunnel. The one failure of our own that may be retried. */
class ConnectionLost extends Error {
    constructor () {
        super('Connection lost')
    }
}

/** The connect was given up because every tunnel that wanted it was switched off. Never shown. */
class Abandoned extends Error { }

/** An error from the SSH stack plus where it happened (which hop, which stage) */
class ConnectFailure extends Error {
    constructor (public cause: unknown, public context: { hop?: string, stage?: 'jump-tunnel', host?: string, port?: number }) {
        super('SSH connection failed')
    }
}

/** The innermost hop keeps its name, as in the SSH tab */
function withContext (error: unknown, context: ConnectFailure['context']): Error {
    if (error instanceof TunnelError || error instanceof ConnectionLost || error instanceof Abandoned) {
        return error
    }
    if (error instanceof ConnectFailure) {
        error.context = { ...context, ...error.context }
        return error
    }
    return new ConnectFailure(error, context)
}

/** One SSH connection, used by every running tunnel of the same profile */
interface Connection {
    profileId: string
    profileName: string
    session: SSHSession|null
    opening: Promise<SSHSession>|null
    /** Sessions (the target and its jump hosts) that are inside start() right now */
    pending: Set<SSHSession>
    /** Switched off while connecting: whatever is still under way is thrown away */
    abandoned: boolean
    /** Dialogs that were open before this connect began, so not ours to close */
    foreignModals: Set<NgbModalRef>
    users: Set<string>
    /** The connection was already open (a terminal tab or another plugin owns it too) */
    reused: boolean
    log: string[]
    subscriptions: Subscription[]
}

interface Runtime {
    state: TunnelState
    connection: Connection|null
    forward: ForwardedPort|null
    /** The forward was already there (configured on the profile): it is not ours to remove */
    adopted: boolean
    forwardSubscription: Subscription|null
    timer: ReturnType<typeof setTimeout>|null
    /** Bumped by every start and stop, so that a slow connect knows it has been overtaken */
    run: number
}

export interface TunnelView {
    state: TunnelState
    /** For a remote tunnel on port 0: the port the server picked */
    boundPort: number|null
    /** Names of the other running tunnels on the same SSH connection */
    sharedWith: string[]
    /** The SSH connection is also used outside this plugin (it was open before the tunnel started) */
    reusedConnection: boolean
    /** The forward is the profile's own, started with the connection */
    adopted: boolean
    /** Progress lines of the connection: fingerprint, key used, banner. Plain text. */
    log: string[]
}

/** Saved tunnels and the SSH connections that carry the running ones */
@Injectable({ providedIn: 'root' })
export class TunnelsService {
    /** Fires when a tunnel is saved, removed or changes state */
    get changed$ (): Observable<void> { return this.changed }
    /** Fires when the saved list changes (a tunnel was added, edited or removed) */
    get saved$ (): Observable<void> { return this.saved }
    private changed = new Subject<void>()
    private saved = new Subject<void>()
    private openModals: NgbModalRef[] = []
    private runtimes = new Map<string, Runtime>()
    private connections = new Map<string, Connection>()
    private abandonedConnections = new Set<Connection>()
    private started = false
    private closing = false

    constructor (
        private injector: Injector,
        private config: ConfigService,
        private profiles: ProfilesService,
        private multiplexer: SSHMultiplexerService,
        private notifications: NotificationsService,
        private ngbModal: NgbModal,
        private translate: TranslateService,
    ) {
        this.ngbModal.activeInstances.subscribe(modals => {
            this.openModals = [...modals]
            // A login that was given up may still ask its next question
            for (const connection of this.abandonedConnections) {
                this.dismissPrompts(connection)
            }
        })
    }

    /** Called once by the module: starts the tunnels marked "start with the app" */
    init (): void {
        if (this.started) {
            return
        }
        this.started = true
        // The window going away (quit, reload) takes every tunnel with it
        window.addEventListener('beforeunload', () => this.shutdown())
        this.config.ready$.toPromise().then(() => {
            for (const tunnel of this.list()) {
                if (tunnel.autoStart) {
                    this.start(tunnel.id, { auto: true }).catch(error => console.error('Tunnels:', error))
                }
            }
        })
    }

    // --- saved tunnels ---

    list (): Tunnel[] {
        return normalizeTunnels(this.config.store.tunnels?.items)
    }

    get (id: string): Tunnel|null {
        return this.list().find(x => x.id === id) ?? null
    }

    create (): Tunnel {
        return newTunnel(this.newId())
    }

    /** Adds or replaces. A running tunnel is stopped first: its settings no longer describe it. */
    async save (tunnel: Tunnel): Promise<void> {
        const clean = normalizeTunnel(tunnel)
        if (!clean) {
            throw new Error('Invalid tunnel')
        }
        await this.stop(clean.id)
        const items = this.list()
        const index = items.findIndex(x => x.id === clean.id)
        if (index >= 0) {
            items[index] = clean
        } else {
            items.push(clean)
        }
        await this.write(items)
    }

    async remove (id: string): Promise<void> {
        await this.stop(id)
        this.runtimes.delete(id)
        await this.write(this.list().filter(x => x.id !== id))
    }

    /** Forwards configured on SSH profiles that could be saved as tunnels. Reads only. */
    async suggestions (): Promise<ForwardSuggestion[]> {
        return suggestionsFromProfiles(await this.sshProfiles(), this.list())
    }

    /** Saves a profile's forward as a tunnel (off, not starting with the app). The profile stays as it is. */
    async saveSuggestion (suggestion: ForwardSuggestion): Promise<Tunnel> {
        const tunnel = fromForwardConfig(suggestion.forward, { id: suggestion.profileId, name: suggestion.profileName }, this.newId())
        await this.save(tunnel)
        return tunnel
    }

    async sshProfiles (): Promise<PartialProfile<Profile>[]> {
        return (await this.profiles.getProfiles()).filter(x => x.type === 'ssh' && !!x.id && !x.isTemplate)
    }

    // --- running tunnels ---

    view (id: string): TunnelView {
        const runtime = this.runtimes.get(id)
        const connection = runtime?.connection ?? null
        const names = new Map(this.list().map(x => [x.id, x.name]))
        return {
            state: runtime?.state ?? INITIAL_STATE,
            boundPort: runtime?.forward?.boundPort ?? null,
            sharedWith: connection ? [...connection.users].filter(x => x !== id).map(x => names.get(x) ?? x) : [],
            reusedConnection: !!connection?.session && connection.reused,
            adopted: !!runtime?.adopted,
            log: connection?.log ?? [],
        }
    }

    get reconnectSettings (): { maxAttempts: number, baseDelayMs: number, maxDelayMs: number } {
        return normalizeReconnectSettings(this.config.store.tunnels?.reconnect)
    }

    async start (id: string, options: { auto?: boolean } = {}): Promise<void> {
        const runtime = this.runtime(id)
        if (!this.get(id) || runtime.state.phase === 'connecting' || runtime.state.phase === 'on') {
            return
        }
        this.clearTimer(runtime)
        this.dispatch(id, { type: 'start', auto: options.auto })
        await this.attempt(id)
    }

    async stop (id: string): Promise<void> {
        const runtime = this.runtimes.get(id)
        if (!runtime) {
            return
        }
        runtime.run++
        this.clearTimer(runtime)
        await this.release(id, runtime)
        this.dispatch(id, { type: 'stop' })
    }

    async stopAll (): Promise<void> {
        await Promise.all([...this.runtimes.keys()].map(id => this.stop(id)))
    }

    get activeCount (): number {
        return [...this.runtimes.values()].filter(x => isActive(x.state)).length
    }

    // --- internals ---

    private newId (): string {
        return `tunnel-${crypto.randomUUID()}`
    }

    private async write (items: Tunnel[]): Promise<void> {
        this.config.store.tunnels.items = items
        await this.config.save()
        this.saved.next()
        this.changed.next()
    }

    private runtime (id: string): Runtime {
        let runtime = this.runtimes.get(id)
        if (!runtime) {
            runtime = { state: INITIAL_STATE, connection: null, forward: null, adopted: false, forwardSubscription: null, timer: null, run: 0 }
            this.runtimes.set(id, runtime)
        }
        return runtime
    }

    private policyFor (id: string): ReconnectPolicy {
        return { enabled: !!this.get(id)?.autoReconnect, ...this.reconnectSettings }
    }

    private dispatch (id: string, event: TunnelEvent): TunnelState {
        const runtime = this.runtime(id)
        runtime.state = nextTunnelState(runtime.state, event, this.policyFor(id))
        this.changed.next()
        return runtime.state
    }

    private clearTimer (runtime: Runtime): void {
        if (runtime.timer !== null) {
            clearTimeout(runtime.timer)
            runtime.timer = null
        }
    }

    private async attempt (id: string): Promise<void> {
        const runtime = this.runtime(id)
        const run = ++runtime.run
        try {
            const tunnel = this.get(id)
            if (!tunnel) {
                throw new TunnelError('This tunnel no longer exists')
            }
            this.precheck(tunnel)
            const profile = await this.findProfile(tunnel.profileId)
            if (runtime.run !== run) {
                return
            }
            const connection = this.connectionFor(profile)
            connection.users.add(id)
            runtime.connection = connection
            this.changed.next()

            const session = await this.open(connection, profile)
            if (runtime.run !== run) {
                // Stopped while connecting; stop() has let go of the connection already
                return
            }
            await this.attachForward(runtime, run, tunnel, session)
            if (runtime.run !== run) {
                return
            }
            this.dispatch(id, { type: 'connected' })
        } catch (error) {
            if (runtime.run === run) {
                await this.fail(id, error)
            }
        }
    }

    /** Refuses before any connection is made what could never work, or must not */
    private precheck (tunnel: Tunnel): void {
        const issues = blockingIssues(tunnel)
        if (issues.length) {
            throw new TunnelError(issues[0].message)
        }
        for (const other of this.list()) {
            const state = this.runtimes.get(other.id)?.state
            if (other.id !== tunnel.id && state && isActive(state) && bindingsConflict(tunnel, other)) {
                throw new TunnelError(`${connectAddress(tunnel)} is already used by the tunnel "${other.name}"`)
            }
        }
        if (typeof ForwardedPort !== 'function') {
            throw new TunnelError('This build of tabby-ssh does not let other plugins create port forwards')
        }
    }

    private async findProfile (profileId: string): Promise<SSHProfile> {
        const profile = (await this.profiles.getProfiles()).find(x => x.id === profileId)
        if (!profile || profile.type !== 'ssh') {
            throw new TunnelError('The SSH profile of this tunnel no longer exists. Edit the tunnel and choose another one.')
        }
        return this.profiles.getConfigProxyForProfile<SSHProfile>(profile as PartialProfile<SSHProfile>)
    }

    private connectionFor (profile: SSHProfile): Connection {
        const key = profile.id
        let connection = this.connections.get(key)
        // A connect that was given up winds down by itself; a new start does not join it
        if (!connection || connection.abandoned) {
            connection = {
                profileId: key, profileName: profile.name, session: null, opening: null, pending: new Set(), abandoned: false,
                foreignModals: new Set(this.openModals), users: new Set(), reused: false, log: [], subscriptions: [],
            }
            this.connections.set(key, connection)
        }
        return connection
    }

    /** The open session of this connection; concurrent callers share one connect and one set of prompts */
    private async open (connection: Connection, profile: SSHProfile): Promise<SSHSession> {
        if (connection.session?.open) {
            return connection.session
        }
        if (!connection.opening) {
            connection.foreignModals = new Set(this.openModals)
            connection.opening = this.connect(connection, profile).finally(() => {
                connection.opening = null
                this.abandonedConnections.delete(connection)
            })
        }
        return connection.opening
    }

    private async connect (connection: Connection, profile: SSHProfile): Promise<SSHSession> {
        connection.log = []
        let reused = false
        const session = await this.sessionFor(profile, connection, 0, () => {
            reused = true
        })
        connection.reused = reused
        connection.session = session
        // Counted like a tab's shell: the connection lives while somebody holds it
        session.ref()
        connection.subscriptions.push(session.willDestroy$.subscribe(() => this.onConnectionClosed(connection, session)))
        if (!connection.users.size) {
            // Every tunnel that wanted it was switched off while it was connecting
            this.closeConnection(connection)
            throw new Abandoned()
        }
        if (!session.open) {
            throw new ConnectionLost()
        }
        return session
    }

    /**
     * Mirrors SSHTabComponent.setupOneSession(): an open connection of the same profile is reused
     * under the multiplexer's own rules, otherwise a new SSHSession is started, through the
     * profile's jump hosts. Host key verification, authentication and every prompt happen inside
     * SSHSession.start(), exactly as for a tab.
     */
    private async sessionFor (profile: SSHProfile, connection: Connection, depth: number, onReuse?: () => void): Promise<SSHSession> {
        if (connection.abandoned) {
            throw new Abandoned()
        }
        if (depth > MAX_JUMP_DEPTH) {
            throw new TunnelError('The jump hosts of this profile form a loop')
        }
        const shared = await this.multiplexer.getSession(profile)
        if (shared && profile.options.reuseSession) {
            this.refuseChangedHostKey(shared)
            onReuse?.()
            return shared
        }

        const session = new SSHSession(this.injector, profile)
        // Nobody reads a warning in a terminal here: a changed key is refused inside host key
        // verification, before authentication, also when verification is switched off
        session.refuseChangedHostKey = true
        if (profile.options.jumpHost) {
            const jumpConnection = (await this.profiles.getProfiles()).find(x => x.id === profile.options.jumpHost)
            if (!jumpConnection) {
                throw new Error(`${profile.options.host}: jump host "${profile.options.jumpHost}" not found in your config`)
            }
            const jumpSession = await this.sessionFor(
                this.profiles.getConfigProxyForProfile<SSHProfile>(jumpConnection as PartialProfile<SSHProfile>),
                connection,
                depth + 1,
            ).catch(error => {
                throw withContext(error, { hop: jumpConnection.name })
            })

            jumpSession.ref()
            session.willDestroy$.subscribe(() => jumpSession.unref())
            jumpSession.willDestroy$.subscribe(() => {
                if (session.open) {
                    // The hop is gone: for this session that is a lost connection, not a clean close
                    session.connectionLost = true
                    session.destroy()
                }
            })

            try {
                const client = jumpSession.ssh
                if (!jumpSession.isReusable || !('openTCPForwardChannel' in client)) {
                    throw new ConnectionLost()
                }
                session.jumpChannel = await client.openTCPForwardChannel({
                    addressToConnectTo: profile.options.host,
                    portToConnectTo: profile.options.port ?? 22,
                    originatorAddress: '127.0.0.1',
                    originatorPort: 0,
                })
            } catch (error) {
                // Nothing will ever start this session; destroying it releases the jump host
                session.destroy()
                throw withContext(error, { stage: 'jump-tunnel', hop: jumpConnection.name, host: profile.options.host, port: profile.options.port ?? 22 })
            }
        }

        // What a tab writes into the terminal goes to the tunnel's details instead
        connection.log = appendLog(connection.log, `Connecting to ${profile.name}`)
        const messages = session.serviceMessage$.subscribe(message => {
            connection.log = appendLog(connection.log, message)
            this.changed.next()
        })
        const prompts = session.keyboardInteractivePrompt$.subscribe(prompt => this.showAuthPrompt(session, prompt, connection))
        connection.pending.add(session)
        try {
            if (this.isAbandoned(connection)) {
                throw new Abandoned()
            }
            await session.start()
            if (this.isAbandoned(connection)) {
                // start() cannot be interrupted while it waits for the network or a host key answer
                throw new Abandoned()
            }
            this.refuseChangedHostKey(session)
        } catch (error) {
            // A session that failed to start would otherwise keep its jump host referenced forever.
            // Not awaited: closing a dead native connection may never report back.
            session.destroy()
            throw this.isAbandoned(connection) ? new Abandoned() : error
        } finally {
            connection.pending.delete(session)
            prompts.unsubscribe()
        }
        connection.subscriptions.push(messages)
        this.multiplexer.addSession(session).catch(() => null)
        return session
    }

    /**
     * Second line of defence, and the only one for a connection a tab opened: with host key
     * verification switched off, tabby-ssh connects to a server whose key has changed. A terminal
     * shows the warning; a tunnel would carry other programs' traffic there unseen, so it does not run.
     */
    private refuseChangedHostKey (session: SSHSession): void {
        if (session.hostKeyChanged) {
            throw new TunnelError(
                `The host key of ${session.profile.options.host} has changed. Tunnels do not run over a connection whose host key could not be verified. ` +
                'If the change is expected, remove the old key in Settings > SSH > Known hosts and connect again.',
            )
        }
    }

    /** The server's own questions (one-time code, password), in the dialog the SSH tab embeds */
    private showAuthPrompt (session: SSHSession, prompt: KeyboardInteractivePrompt, connection: Connection): void {
        if (connection.abandoned) {
            prompt.reject()
            return
        }
        let modal: NgbModalRef|null = this.ngbModal.open(TunnelAuthModalComponent, { backdrop: 'static' })
        const instance = modal.componentInstance as TunnelAuthModalComponent
        instance.prompt = prompt
        instance.profile = session.profile
        instance.title = connection.profileName
        const closed = session.willDestroy$.subscribe(() => modal?.dismiss())
        const done = () => {
            modal = null
            closed.unsubscribe()
            // Closed without an answer: the same as Cancel. A no-op when it was answered.
            prompt.reject()
        }
        modal.result.then(done, done)
    }

    private async attachForward (runtime: Runtime, run: number, tunnel: Tunnel, session: SSHSession): Promise<void> {
        const config = toForwardConfig(tunnel)
        const where = formatEndpoint(config.host, config.port)
        const remote = (x: { type: string }) => x.type === 'Remote'
        const existing = session.forwardedPorts.find(x => remote(x) === remote(config) && x.host === config.host && Number(x.port) === config.port && config.port !== 0)
        if (existing) {
            const same = sameForward(existing.toConfig(), config)
            if (same && existing.stats.state === 'starting') {
                // The profile's own forward: start() has kicked it off and not waited for it
                const outcome = await waitForForward(existing.stats, FORWARD_START_TIMEOUT_MS)
                if (runtime.run !== run) {
                    return
                }
                if (!session.open) {
                    throw new ConnectionLost()
                }
                if (outcome === 'timeout') {
                    throw new TunnelError(`The profile's own forward on ${where} did not start in time`)
                }
            }
            if (same && existing.stats.state === 'error') {
                throw new TunnelError(existing.stats.error ?? `The profile's own forward on ${where} failed`)
            }
            if (existing.stats.state === 'listening' && same) {
                // The profile forwards this port itself and did so when the connection opened
                runtime.forward = existing
                runtime.adopted = true
                this.watchForward(tunnel.id, runtime, existing)
                return
            }
            throw new TunnelError(`This SSH connection already has a different or stopped forward on ${where}. Change it in the profile or in the Ports panel of its tab.`)
        }

        const forward = Object.assign(new ForwardedPort(), config) as ForwardedPort
        try {
            await session.addPortForward(forward)
        } catch (error) {
            // tabby-ssh has put the readable reason (port in use, not allowed, ...) on the forward
            const reason = forward.stats.error ?? formatSSHError(describeSSHError(error))
            await session.removePortForward(forward).catch(() => null)
            throw new TunnelError(reason)
        }
        if (runtime.run !== run || !session.open) {
            // Stopped, or the connection went away, while the listener was starting
            await session.removePortForward(forward).catch(() => null)
            if (runtime.run === run) {
                throw new ConnectionLost()
            }
            return
        }
        runtime.forward = forward
        runtime.adopted = false
        this.watchForward(tunnel.id, runtime, forward)
    }

    /** A forward can fail later (its interface goes away) or be stopped from a tab's Ports panel */
    private watchForward (id: string, runtime: Runtime, forward: ForwardedPort): void {
        runtime.forwardSubscription?.unsubscribe()
        runtime.forwardSubscription = forward.stats.changed$.subscribe(() => {
            if (runtime.forward !== forward || runtime.state.phase !== 'on') {
                return
            }
            if (forward.stats.state === 'error') {
                this.fail(id, new TunnelError(forward.stats.error ?? 'The listener failed')).catch(() => null)
            } else if (forward.stats.state === 'stopped' && runtime.connection?.session?.open) {
                // Stopped by hand elsewhere. When the whole connection goes, onConnectionClosed() reports it.
                this.stop(id).catch(() => null)
            }
        })
    }

    /** Takes the tunnel's forward down and lets go of its connection; the last one out closes it */
    private async release (id: string, runtime: Runtime): Promise<void> {
        runtime.forwardSubscription?.unsubscribe()
        runtime.forwardSubscription = null
        const { connection, forward, adopted } = runtime
        runtime.forward = null
        runtime.adopted = false
        runtime.connection = null
        if (forward && !adopted && connection?.session) {
            await connection.session.removePortForward(forward).catch(() => null)
        }
        if (connection) {
            connection.users.delete(id)
            if (!connection.users.size) {
                if (connection.opening) {
                    this.abandon(connection)
                } else {
                    this.closeConnection(connection)
                }
            }
        }
    }

    /** A method, because the flag changes while start() is awaited */
    private isAbandoned (connection: Connection): boolean {
        return connection.abandoned
    }

    /** Nobody wants the connection that is still being made: stop the login and close its dialogs */
    private abandon (connection: Connection): void {
        connection.abandoned = true
        this.abandonedConnections.add(connection)
        if (this.connections.get(connection.profileId) === connection) {
            this.connections.delete(connection.profileId)
        }
        for (const session of [...connection.pending]) {
            // Drops the connection if there is one already; start() then ends by itself
            session.destroy().catch(() => null)
        }
        this.dismissPrompts(connection)
    }

    /**
     * Closes the password, passphrase, user name and one-time-code dialogs that opened since this
     * connect began: the same as Cancel. The host key question stays: its answer is about the
     * host, and one such dialog serves every tab that is connecting to it.
     */
    private dismissPrompts (connection: Connection): void {
        for (const modal of [...this.openModals]) {
            const instance: unknown = modal.componentInstance
            if (!connection.foreignModals.has(modal) && (instance instanceof PromptModalComponent || instance instanceof TunnelAuthModalComponent)) {
                modal.dismiss()
            }
        }
    }

    private closeConnection (connection: Connection): void {
        if (this.connections.get(connection.profileId) === connection) {
            this.connections.delete(connection.profileId)
        }
        for (const subscription of connection.subscriptions.splice(0)) {
            subscription.unsubscribe()
        }
        const session = connection.session
        connection.session = null
        // Closes the SSH connection unless a tab (or another profile's tunnel) still holds it
        session?.unref()
    }

    /** The SSH connection ended underneath its tunnels */
    private onConnectionClosed (connection: Connection, session: SSHSession): void {
        if (connection.session !== session || this.closing) {
            return
        }
        connection.session = null
        if (this.connections.get(connection.profileId) === connection) {
            this.connections.delete(connection.profileId)
        }
        for (const subscription of connection.subscriptions.splice(0)) {
            subscription.unsubscribe()
        }
        for (const id of [...connection.users]) {
            const runtime = this.runtimes.get(id)
            if (runtime?.connection === connection && runtime.state.phase === 'on') {
                // SSHSession has closed the listeners already
                runtime.forward = null
                this.fail(id, new ConnectionLost()).catch(() => null)
            }
        }
    }

    private async fail (id: string, error: unknown): Promise<void> {
        const runtime = this.runtime(id)
        const name = this.get(id)?.name ?? id
        let message = ''
        let retryable = false
        if (error instanceof Abandoned) {
            // Given up on purpose: no error, no notification
            await this.release(id, runtime)
            this.dispatch(id, { type: 'stop' })
            return
        }
        if (error instanceof TunnelError) {
            message = error.message
        } else if (error instanceof ConnectionLost) {
            const lost = connectionLostFailure(runtime.connection?.profileName ?? '')
            message = lost.message
            retryable = lost.retryable
        } else {
            const failure = error instanceof ConnectFailure ? error : new ConnectFailure(error, {})
            const friendly = describeSSHError(failure.cause, failure.context)
            const stage = (failure.cause as { context?: { stage?: string } }|null)?.context?.stage ?? failure.context.stage
            retryable = isRetryableFailure(friendly.kind, stage)
            message = formatSSHError(friendly)
            if (friendly.kind === 'host-key-rejected') {
                message += ' The tunnel stays off. Nothing was sent to the server.'
            }
        }
        await this.release(id, runtime)
        const state = this.dispatch(id, { type: 'failed', message, retryable, now: Date.now() })
        if (state.phase === 'waiting' && state.retryAt !== null) {
            runtime.timer = setTimeout(() => {
                runtime.timer = null
                if (this.dispatch(id, { type: 'retry' }).phase === 'connecting') {
                    this.attempt(id).catch(() => null)
                }
            }, Math.max(0, state.retryAt - Date.now()))
        }
        if (this.config.store.tunnels?.notifications) {
            if (state.phase === 'error') {
                this.notifications.error(this.translate.instant('Tunnel "{name}" is off', { name }), message)
            } else if (state.phase === 'waiting' && state.attempt === 1) {
                this.notifications.notice(this.translate.instant('Tunnel "{name}" lost its connection, reconnecting', { name }))
            }
        }
    }

    private shutdown (): void {
        this.closing = true
        for (const runtime of this.runtimes.values()) {
            runtime.run++
            this.clearTimer(runtime)
        }
        for (const connection of [...this.connections.values()]) {
            // Not unref(): the window is closing, tabs included
            connection.session?.destroy().catch(() => null)
        }
    }
}
