import * as fs from 'mz/fs'
import * as crypto from 'crypto'
import colors from 'ansi-colors'
import stripAnsi from 'strip-ansi'
import * as shellQuote from 'shell-quote'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { Injector } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { ConfigService, FileProvidersService, NotificationsService, PromptModalComponent, LogService, Logger, TranslateService, Platform, HostAppService } from 'tabby-core'
import { Socket } from 'net'
import { Subject, Observable, merge } from 'rxjs'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { preferKnownHostKeyAlgorithms } from '../knownHosts/knownHostsFormat'
import { SFTPSession } from './sftp'
import { SSHAlgorithmType, SSHProfile, AutoPrivateKeyLocator, PortForwardType, ForwardedPortConfig } from '../api'
import { ForwardedPort } from './forwards'
import { X11Socket } from './x11'
import { supportedAlgorithms } from '../algorithms'
import { requestShellPTY, SSHShellChannelOptions } from './shellChannel'
import * as russh from 'russh'
import { passwordToRememberAfterFailure, selectNextAuthMethod, updateAuthPlanAfterFailure, withoutStoredSecrets } from './authMethodSelection'
import { bridgeSocketToChannel, BridgeStats } from './socketChannel'
import { SSHConnectionError, SSHErrorContext, describeSSHError, formatSSHError, tagSSHError } from './errors'
import { ProxyCommand } from './proxyCommand'
import { ConnectDeadline, DEFAULT_CONNECT_TIMEOUT_MS } from './connectTimeout'
import { canAnswerRoundWithSavedPassword, isPasswordLikePrompt } from './keyboardInteractive'
import { sameForwardBinding } from './forwardState'
import { listAgentIdentities } from './agentIdentities'

const WINDOWS_OPENSSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'

export interface Prompt {
    prompt: string
    echo?: boolean
}

type AuthMethod = {
    type: 'none'|'prompt-password'|'hostbased'
} | {
    type: 'keyboard-interactive',
    savedPassword?: string
} | {
    type: 'saved-password',
    password: string
} | {
    type: 'publickey'
    name: string
    contents: Buffer
} | ({
    type: 'agent',
    publicKey?: russh.SshPublicKey
} & ({
    kind: 'unix-socket',
    path: string
} | {
    kind: 'named-pipe',
    path: string
} | {
    kind: 'pageant',
}))

/** What to show in "Tried: ..." - never contains a secret */
function describeAuthMethod (m: AuthMethod): string {
    switch (m.type) {
        case 'none': return 'none'
        case 'hostbased': return 'hostbased'
        case 'prompt-password': return 'password'
        case 'saved-password': return 'saved password'
        case 'keyboard-interactive': return 'keyboard-interactive'
        case 'publickey': return `key ${m.name}`
        case 'agent': return 'agent'
    }
}

export interface RestorableForward {
    config: ForwardedPortConfig
    /** False when the user had stopped it before the session ended */
    active: boolean
}

function sshAuthTypeForMethod (m: AuthMethod): string {
    switch (m.type) {
        case 'none': return 'none'
        case 'hostbased': return 'hostbased'
        case 'prompt-password': return 'password'
        case 'saved-password': return 'password'
        case 'keyboard-interactive': return 'keyboard-interactive'
        case 'publickey': return 'publickey'
        case 'agent': return 'publickey'
    }
}

export class KeyboardInteractivePrompt {
    readonly responses: string[] = []
    /** Set by the UI: store the password given in this round once authentication succeeds */
    remember = false
    /** The user name authentication is running for (the profile may leave it empty) */
    username: string|null = null
    /** The profile being authenticated: differs from the tab's profile for a jump host */
    profile: SSHProfile|null = null
    /** False when the UI must not fill in the stored password (see SSHSession.hostKeyChangedUnverified) */
    allowStoredPassword = true

    private _resolve: (value: string[]) => void
    private _reject: (reason: any) => void
    readonly promise = new Promise<string[]>((resolve, reject) => {
        this._resolve = resolve
        this._reject = reject
    })

    constructor (
        public name: string,
        public instruction: string,
        public prompts: Prompt[],
    ) {
        this.responses = new Array(this.prompts.length).fill('')
    }

    isAPasswordPrompt (index: number): boolean {
        return isPasswordLikePrompt(this.prompts[index])
    }

    respond (): void {
        this._resolve(this.responses)
    }

    reject (): void {
        this._reject(new Error('Keyboard-interactive auth rejected'))
    }
}

export class SSHSession {
    shell?: russh.Channel
    ssh: russh.SSHClient|russh.AuthenticatedSSHClient
    sftp?: russh.SFTP
    forwardedPorts: ForwardedPort[] = []
    jumpChannel: russh.NewChannel|null = null
    savedPassword?: string
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    get keyboardInteractivePrompt$ (): Observable<KeyboardInteractivePrompt> { return this.keyboardInteractivePrompt }
    get willDestroy$ (): Observable<void> { return this.willDestroy }

    activePrivateKey: russh.KeyPair|null = null
    authUsername: string|null = null

    open = false
    /** True when the connection went away underneath us, as opposed to being closed from this side */
    connectionLost = false
    get forwardsChanged$ (): Observable<void> { return this.forwardsChanged }

    private logger: Logger
    private refCount = 0
    private allAuthMethods: AuthMethod[] = []
    private serviceMessage = new Subject<string>()
    private keyboardInteractivePrompt = new Subject<KeyboardInteractivePrompt>()
    private willDestroy = new Subject<void>()

    private passwordStorage: PasswordStorageService
    private ngbModal: NgbModal
    private hostApp: HostAppService
    private notifications: NotificationsService
    private fileProviders: FileProvidersService
    private config: ConfigService
    private translate: TranslateService
    private knownHosts: SSHKnownHostsService
    private privateKeyImporters: AutoPrivateKeyLocator[]
    private previouslyDisconnected = false
    private destroyed = false
    private forwardsChanged = new Subject<void>()
    private restorableForwards: RestorableForward[] = []
    private hostKeyRejected = false
    private proxyCommand: ProxyCommand|null = null
    /**
     * The server's key is not the one on record and the connection went on only because host key
     * verification is switched off. Nothing stored is handed to such a server: no saved password,
     * no agent forwarding. The user can still type a password.
     */
    private hostKeyChangedUnverified = false
    /**
     * Set before start(): a server whose key differs from the one on record is refused during host
     * key verification even when verification is switched off in the settings. For connections
     * nobody watches (port forwards without a terminal). Off by default.
     */
    refuseChangedHostKey = false
    /** The connection was made although the server's key is not the one on record (verification is off) */
    get hostKeyChanged (): boolean { return this.hostKeyChangedUnverified }
    /** A shell of this connection asked for X11 forwarding, so the server may open X11 channels */
    private x11Requested = false
    private authCancelled = false
    private triedAuthMethods: string[] = []
    private serverAuthMethods: string[] = []

    get isReusable (): boolean {
        return this.open && !this.previouslyDisconnected && this.ssh instanceof russh.AuthenticatedSSHClient
    }

    constructor (
        private injector: Injector,
        public profile: SSHProfile,
    ) {
        this.logger = injector.get(LogService).create(`ssh-${profile.options.host}-${profile.options.port}`)

        this.passwordStorage = injector.get(PasswordStorageService)
        this.ngbModal = injector.get(NgbModal)
        this.hostApp = injector.get(HostAppService)
        this.notifications = injector.get(NotificationsService)
        this.fileProviders = injector.get(FileProvidersService)
        this.config = injector.get(ConfigService)
        this.translate = injector.get(TranslateService)
        this.knownHosts = injector.get(SSHKnownHostsService)
        this.privateKeyImporters = injector.get(AutoPrivateKeyLocator, [])

        this.willDestroy$.subscribe(() => {
            this.restorableForwards = this.forwardedPorts
                .filter(x => x.adHoc)
                .map(x => ({ config: x.toConfig(), active: x.stats.state !== 'stopped' }))
            for (const port of this.forwardedPorts) {
                port.stopLocalListener()
                port.stats.transition('stop')
            }
        })
    }

    private addPublicKeyAuthMethod (name: string, contents: Buffer) {
        this.allAuthMethods.push({
            type: 'publickey',
            name,
            contents,
        })
    }

    async init (): Promise<void> {
        this.allAuthMethods = [{ type: 'none' }]
        if (!this.profile.options.auth || this.profile.options.auth === 'agent') {
            const spec = await this.getAgentConnectionSpec()
            if (!spec) {
                // getAgentConnectionSpec() already emitted a detailed reason.
            } else {
                // If user configured specific private keys, try to load their corresponding
                // .pub files and use them first for agent-identity authentication
                if (this.profile.options.privateKeys.length) {
                    const held = await listAgentIdentities(() => russh.SSHAgentStream.connect(spec))
                    for (let pk of this.profile.options.privateKeys) {
                        pk = pk.replace('%h', this.profile.options.host)
                        pk = pk.replace('%r', this.profile.options.user)

                        // Try to load as public key file
                        let pubKeyPath = pk
                        if (!pk.endsWith('.pub')) {
                            pubKeyPath = pk + '.pub'
                        }

                        try {
                            const pubKeyContent = await this.fileProviders.retrieveFile(pubKeyPath)
                            const publicKey = russh.parsePublicKey(pubKeyContent.toString('utf-8'))
                            // A refused signature would spoil the connection for the key file that comes next
                            const usable = held?.some(x => x.equals(publicKey.bytes())) ?? true
                            this.allAuthMethods.push(...usable ? [{ type: 'agent', ...spec, publicKey } as AuthMethod] : [])
                            this.emitServiceMessage(usable ? `Loaded public key for agent auth: ${pubKeyPath}` : `The agent does not hold ${pubKeyPath}`)
                        } catch (error) {
                            // Not a public key file or doesn't exist, skip
                            this.emitServiceMessage(
                                `Could not load public key for agent auth from ${pubKeyPath}: ${error}. ` +
                                `Agent-identity authentication will not be attempted for this key.`,
                            )
                        }
                    }
                }

                // Always add fallback agent auth that tries all keys
                this.allAuthMethods.push({
                    type: 'agent',
                    ...spec,
                })
            }
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'publicKey') {
            if (this.profile.options.privateKeys.length) {
                for (let pk of this.profile.options.privateKeys) {
                    // eslint-disable-next-line @typescript-eslint/init-declarations
                    let contents: Buffer
                    pk = pk.replace('%h', this.profile.options.host)
                    pk = pk.replace('%r', this.profile.options.user)
                    try {
                        contents = await this.fileProviders.retrieveFile(pk)
                    } catch (error) {
                        const reason = formatSSHError(describeSSHError(error, { stage: 'key' }))
                        this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Could not load private key ${pk}: ${reason}`)
                        continue
                    }

                    // If the file parses as a public key, it was likely a .pub file
                    // mistakenly configured in the privateKeys list. In that case,
                    // skip it here and warn the user instead of treating it as a
                    // private key.
                    try {
                        russh.parsePublicKey(contents.toString('utf-8'))
                        this.emitServiceMessage(
                            colors.bgYellow.yellow.black(' ! ') +
                            ` Expected a private key, but ${pk} appears to be a public key. Skipping it for private key authentication.`,
                        )
                        continue
                    } catch {
                        // Not a valid public key; treat the file contents as a private key below.
                    }

                    this.addPublicKeyAuthMethod(pk, contents)
                }
            } else {
                for (const importer of this.privateKeyImporters) {
                    for (const [name, contents] of await importer.getKeys()) {
                        this.addPublicKeyAuthMethod(name, contents)
                    }
                }
            }
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            if (typeof this.profile.options.password === 'string') {
                this.allAuthMethods.push({ type: 'saved-password', password: this.profile.options.password })
            }
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'keyboardInteractive') {
            if (typeof this.profile.options.password === 'string') {
                this.allAuthMethods.push({ type: 'keyboard-interactive', savedPassword: this.profile.options.password })
            }
            this.allAuthMethods.push({ type: 'keyboard-interactive' })
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            this.allAuthMethods.push({ type: 'prompt-password' })
        }
        this.allAuthMethods.push({ type: 'hostbased' })
    }

    private async populateStoredPasswordsForResolvedUsername (): Promise<void> {
        if (!this.authUsername) {
            return
        }

        const storedPassword = await this.passwordStorage.loadPassword(this.profile, this.authUsername)
        if (storedPassword == null) {
            return
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            const hasSavedPassword = this.allAuthMethods.some(method => method.type === 'saved-password' && method.password === storedPassword)
            if (!hasSavedPassword) {
                const promptIndex = this.allAuthMethods.findIndex(method => method.type === 'prompt-password')
                const insertIndex = promptIndex >= 0 ? promptIndex : this.allAuthMethods.length
                this.allAuthMethods.splice(insertIndex, 0, { type: 'saved-password', password: storedPassword })
            }
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'keyboardInteractive') {
            const existingSaved = this.allAuthMethods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === storedPassword)
            if (!existingSaved) {
                const updatable = this.allAuthMethods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === undefined)
                if (updatable && updatable.type === 'keyboard-interactive') {
                    updatable.savedPassword = storedPassword
                } else {
                    this.allAuthMethods.push({ type: 'keyboard-interactive', savedPassword: storedPassword })
                }
            }
        }
    }

    private async getAgentConnectionSpec (): Promise<russh.AgentConnectionSpec|null> {
        if (this.hostApp.platform === Platform.Windows) {
            if (this.config.store.ssh.agentType === 'auto') {
                let pipeExists = false
                try {
                    await fs.stat(WINDOWS_OPENSSH_AGENT_PIPE)
                    pipeExists = true
                } catch (e) {
                    if (e.code === 'EBUSY') {
                        pipeExists = true
                    }
                }

                if (pipeExists) {
                    return {
                        kind: 'named-pipe',
                        path: WINDOWS_OPENSSH_AGENT_PIPE,
                    }
                } else if (russh.isPageantRunning()) {
                    return {
                        kind: 'pageant',
                    }
                } else {
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Agent auth selected, but no running Agent process is found`)
                }
            } else if (this.config.store.ssh.agentType === 'pageant') {
                return {
                    kind: 'pageant',
                }
            } else {
                return {
                    kind: 'named-pipe',
                    path: this.config.store.ssh.agentPath || WINDOWS_OPENSSH_AGENT_PIPE,
                }
            }
        } else {
            const configuredPath = (this.config.store.ssh.agentPath ?? '').trim()
            const envPath = (process.env.SSH_AUTH_SOCK ?? '').trim()
            const agentSocketPath = configuredPath || envPath

            if (!agentSocketPath) {
                this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ' Agent auth selected, but SSH_AUTH_SOCK is not set')
                return null
            }

            // Skip filesystem checks for abstract namespace sockets.
            if (!agentSocketPath.startsWith('@')) {
                try {
                    const stat = await fs.stat(agentSocketPath)
                    if (!stat.isSocket()) {
                        this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Agent socket path is not a Unix socket: ${agentSocketPath}`)
                        return null
                    }
                } catch (e) {
                    const reason = formatSSHError(describeSSHError(e, { stage: 'agent' }))
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Could not access agent socket ${agentSocketPath}: ${reason}`)
                    return null
                }
            }

            return {
                kind: 'unix-socket',
                path: agentSocketPath,
            }
        }
        return null
    }

    async openSFTP (): Promise<SFTPSession> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open SFTP session before auth')
        }
        if (!this.sftp) {
            this.sftp = await this.ssh.activateSFTP(await this.ssh.openSessionChannel())
        }
        return new SFTPSession(this.sftp, this.injector)
    }

    private async startProxyCommand (command: string): Promise<ProxyCommand> {
        // parse() yields operator objects for things like && or |, which cannot be run: a
        // single process is started, not a shell. Dropping them silently would turn
        // "a && b" into "a b", so refuse instead.
        const argv = shellQuote.parse(command)
        if (!argv.every((x): x is string => typeof x === 'string')) {
            throw new Error('Proxy command contains shell operators, which are not supported')
        }
        const proxy = await ProxyCommand.start(argv[0], argv.slice(1), line => {
            // Not logged: this is another program's output. The terminal shows it, like ssh does.
            this.serviceMessage.next(colors.bgBlue.black(' Proxy command ') + ` ${line}`)
        })
        if (this.destroyed) {
            proxy.stop()
            throw new Error('Disconnect')
        }
        this.proxyCommand = proxy
        return proxy
    }

    async start (): Promise<void> {
        await this.init()

        const algorithms = {}
        for (const key of Object.values(SSHAlgorithmType)) {
            algorithms[key] = this.profile.options.algorithms[key].filter(x => supportedAlgorithms[key].includes(x))
        }

        const errorContext: SSHErrorContext = { host: this.profile.options.host, port: this.profile.options.port ?? 22, proxyCommand: !!this.profile.options.proxyCommand || undefined }
        // Not the native connectionTimeoutSeconds: that one keeps running while the host key prompt is open.
        const configuredTimeout = this.profile.options.readyTimeout ?? 0
        const deadline = new ConnectDeadline(configuredTimeout > 0 ? configuredTimeout : DEFAULT_CONNECT_TIMEOUT_MS)
        const timedOut = () => new SSHConnectionError('Connection timeout', {
            kind: 'timeout',
            context: { ...errorContext, stage: 'connect', timeoutSeconds: deadline.seconds },
        })
        this.hostKeyRejected = false
        this.hostKeyChangedUnverified = false

        let hostKeyAlgorithms = this.profile.options.algorithms[SSHAlgorithmType.HOSTKEY].filter(x => supportedAlgorithms[SSHAlgorithmType.HOSTKEY].includes(x))
        try {
            // Like OpenSSH: ask for a key of a type that is already on record for this host first,
            // so that a known host is checked against its known key
            hostKeyAlgorithms = preferKnownHostKeyAlgorithms(hostKeyAlgorithms, await this.knownHosts.knownKeyTypes(
                (this.profile.options.host || '').trim(),
                this.profile.options.port ?? 22,
            ))
        } catch {
            // The known hosts file cannot be read: verifyHostKey() reports that and decides
        }

        try {
            // eslint-disable-next-line @typescript-eslint/init-declarations
            let transport: russh.SshTransport
            if (this.profile.options.proxyCommand) {
                this.emitServiceMessage(colors.bgBlue.black(' Proxy command ') + ` Using ${this.profile.options.proxyCommand}`)

                const proxy = await this.startProxyCommand(this.profile.options.proxyCommand)
                transport = await deadline.race(russh.SshTransport.newSocket(proxy.address), timedOut)
            } else if (this.jumpChannel) {
                transport = await deadline.race(russh.SshTransport.newSshChannel(this.jumpChannel.take()), timedOut)
                this.jumpChannel = null
            } else if (this.profile.options.socksProxyHost) {
                this.emitServiceMessage(colors.bgBlue.black(' Proxy ') + ` Using ${this.profile.options.socksProxyHost}:${this.profile.options.socksProxyPort}`)
                transport = await deadline.race(russh.SshTransport.newSocksProxy(
                    this.profile.options.socksProxyHost,
                    this.profile.options.socksProxyPort ?? 1080,
                    this.profile.options.host,
                    this.profile.options.port ?? 22,
                ), timedOut)
            } else if (this.profile.options.httpProxyHost) {
                this.emitServiceMessage(colors.bgBlue.black(' Proxy ') + ` Using ${this.profile.options.httpProxyHost}:${this.profile.options.httpProxyPort}`)
                transport = await deadline.race(russh.SshTransport.newHttpProxy(
                    this.profile.options.httpProxyHost,
                    this.profile.options.httpProxyPort ?? 8080,
                    this.profile.options.host,
                    this.profile.options.port ?? 22,
                ), timedOut)
            } else {
                transport = await deadline.race(russh.SshTransport.newSocket(`${this.profile.options.host.trim()}:${this.profile.options.port ?? 22}`), timedOut)
            }

            this.ssh = await deadline.race(russh.SSHClient.connect(
                transport,
                async key => {
                    // The user may take as long as they like to read the fingerprint.
                    deadline.pause()
                    try {
                        if (!await this.verifyHostKey(key)) {
                            this.hostKeyRejected = true
                            return false
                        }
                    } catch (error) {
                        this.hostKeyRejected = true
                        throw error
                    } finally {
                        deadline.resume()
                    }
                    this.logger.info('Host key verified')
                    return true
                },
                {
                    preferred: {
                        ciphers: this.profile.options.algorithms[SSHAlgorithmType.CIPHER].filter(x => supportedAlgorithms[SSHAlgorithmType.CIPHER].includes(x)),
                        kex: this.profile.options.algorithms[SSHAlgorithmType.KEX].filter(x => supportedAlgorithms[SSHAlgorithmType.KEX].includes(x)),
                        mac: this.profile.options.algorithms[SSHAlgorithmType.HMAC].filter(x => supportedAlgorithms[SSHAlgorithmType.HMAC].includes(x)),
                        key: hostKeyAlgorithms,
                        compression: this.profile.options.algorithms[SSHAlgorithmType.COMPRESSION].filter(x => supportedAlgorithms[SSHAlgorithmType.COMPRESSION].includes(x)),
                    },
                    keepaliveIntervalSeconds: this.profile.options.keepaliveInterval ? Math.round(this.profile.options.keepaliveInterval / 1000) : undefined,
                    keepaliveCountMax: this.profile.options.keepaliveCountMax,
                },
            ), timedOut, late => {
                // The native connect cannot be aborted; drop the connection if it still completes.
                late.disconnect().catch(() => null)
            })
            this.proxyCommand?.mute()
        } catch (error) {
            const proxy = this.proxyCommand
            // Set from the host key callback
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (proxy && !this.hostKeyRejected) {
                errorContext.proxyExit = await proxy.whenExited(error instanceof SSHConnectionError ? 0 : 500) ?? undefined
            }
            proxy?.stop()
            // Set from the host key callback
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            throw tagSSHError(error, { ...errorContext, stage: 'connect' }, this.hostKeyRejected ? 'host-key-rejected' : undefined)
        } finally {
            deadline.stop()
        }

        this.ssh.banner$.subscribe(banner => {
            if (!this.profile.options.skipBanner) {
                this.emitServiceMessage(banner)
            }
        })

        this.previouslyDisconnected = false
        this.ssh.disconnect$.subscribe(() => {
            if (!this.previouslyDisconnected) {
                this.previouslyDisconnected = true
                if (!this.destroyed) {
                    this.connectionLost = true
                }
                // Let service messages drain
                setTimeout(() => {
                    this.destroy()
                })
            }
        })

        // Authentication

        this.authUsername ??= this.profile.options.user
        if (!this.authUsername) {
            const modal = this.ngbModal.open(PromptModalComponent)
            modal.componentInstance.prompt = `Username for ${this.profile.options.host}`
            try {
                const result = await modal.result.catch(() => null)
                this.authUsername = result?.value ?? null
            } catch {
                this.authUsername = 'root'
            }
        }

        if (this.authUsername?.startsWith('$')) {
            try {
                const result = process.env[this.authUsername.slice(1)]
                this.authUsername = result ?? this.authUsername
            } catch {
                this.authUsername = 'root'
            }
        }

        await this.populateStoredPasswordsForResolvedUsername()

        const authContext = { ...errorContext, stage: 'auth' as const, user: this.authUsername ?? undefined }
        // eslint-disable-next-line @typescript-eslint/init-declarations
        let authenticatedClient: russh.AuthenticatedSSHClient|null
        try {
            authenticatedClient = await this.handleAuth()
        } catch (error) {
            this.ssh.disconnect().catch(() => null)
            throw tagSSHError(error, authContext)
        }
        if (authenticatedClient) {
            this.ssh = authenticatedClient
        } else {
            this.ssh.disconnect().catch(() => null)
            // A stored password is only removed where the server actually rejected it (see _handleAuth):
            // a cancelled prompt or a dropped connection says nothing about the password.
            // eslint-disable-next-line @typescript-eslint/init-declarations
            let kind: 'connection-lost'|'auth-cancelled'|'auth-failed'
            if (this.authCancelled) {
                kind = 'auth-cancelled'
            // Set from the disconnect callback
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            } else if (this.previouslyDisconnected) {
                kind = 'connection-lost'
            } else {
                kind = 'auth-failed'
            }
            throw new SSHConnectionError('Authentication rejected', {
                kind,
                context: { ...authContext, triedMethods: [...this.triedAuthMethods], serverMethods: [...this.serverAuthMethods] },
            })
        }

        // auth success

        if (this.savedPassword != null) {
            this.passwordStorage.savePassword(this.profile, this.savedPassword, this.authUsername ?? undefined)
        }

        for (const fwConfig of this.profile.options.forwardedPorts) {
            const fw = Object.assign(new ForwardedPort(), fwConfig)
            this.addPortForward(fw).catch(e => {
                this.notifications.error(
                    this.translate.instant(_('Failed to forward port {fw}'), { fw: fw.toString() }),
                    fw.stats.error ?? e.toString(),
                )
            })
        }

        this.open = true

        this.ssh.tcpChannelOpen$.subscribe(async event => {
            this.logger.info(`Incoming forwarded connection: ${event.clientAddress}:${event.clientPort} -> ${event.targetAddress}:${event.targetPort}`)

            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot open agent channel before auth')
            }

            const channel = await this.ssh.activateChannel(event.channel)

            const forward = this.forwardedPorts.find(x =>
                x.type === PortForwardType.Remote && x.stats.state === 'listening' &&
                (x.boundPort ?? x.port) === event.targetPort && x.host === event.targetAddress)
            if (!forward) {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Rejected incoming forwarded connection for unrecognized port ${event.targetAddress}:${event.targetPort}`)
                channel.close()
                return
            }

            const socket = new Socket()
            socket.connect(forward.targetPort, forward.targetAddress)
            socket.on('error', e => {
                // The bridge below closes the channel once the failed socket closes.
                // eslint-disable-next-line @typescript-eslint/no-base-to-string
                this.logger.warn(`Could not forward the remote connection to ${forward.targetAddress}:${forward.targetPort}: ${e}`)
            })

            this.setupSocketChannelEvents(channel, socket, 'Remote forward', forward)

            socket.on('connect', () => {
                this.logger.info('Connection forwarded')
            })
        })

        this.ssh.x11ChannelOpen$.subscribe(async event => {
            this.logger.info(`Incoming X11 connection from ${event.clientAddress}:${event.clientPort}`)
            const displaySpec = (this.config.store.ssh.x11Display || process.env.DISPLAY) ?? 'localhost:0'
            this.logger.debug(`Trying display ${displaySpec}`)

            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot open agent channel before auth')
            }

            const channel = await this.ssh.activateChannel(event.channel)

            if (!this.x11Requested) {
                // Would hand the server a connection to the local X server nobody asked for
                this.logger.warn('Rejecting unsolicited X11 channel: X11 forwarding was not requested')
                await channel.close()
                return
            }

            const socket = new X11Socket()
            try {
                const x11Stream = await socket.connect(displaySpec)
                this.logger.info('Connection forwarded')
                this.setupSocketChannelEvents(channel, x11Stream, 'X11 forward')
            } catch (e) {
                // eslint-disable-next-line @typescript-eslint/no-base-to-string
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Could not connect to the X server: ${e}`)
                this.emitServiceMessage(`    Tabby Plus tried to connect to ${JSON.stringify(X11Socket.resolveDisplaySpec(displaySpec))} based on the DISPLAY environment var (${displaySpec})`)
                if (process.platform === 'win32') {
                    this.emitServiceMessage('    To use X forwarding, you need a local X server, e.g.:')
                    this.emitServiceMessage('    * VcXsrv: https://sourceforge.net/projects/vcxsrv/')
                    this.emitServiceMessage('    * Xming: https://sourceforge.net/projects/xming/')
                }
                channel.close()
            }
        })

        this.ssh.agentChannelOpen$.subscribe(async newChannel => {
            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot open agent channel before auth')
            }

            const channel = await this.ssh.activateChannel(newChannel)

            if (!this.profile.options.agentForward || this.hostKeyChangedUnverified) {
                this.logger.warn('Rejecting unsolicited agent channel: agent forwarding is disabled')
                await channel.close()
                return
            }

            const spec = await this.getAgentConnectionSpec()
            if (!spec) {
                await channel.close()
                return
            }

            const agent = await russh.SSHAgentStream.connect(spec)
            channel.data$.subscribe(data => agent.write(data))
            agent.data$.subscribe(data => channel.write(data), undefined, () => channel.close())
            channel.closed$.subscribe(() => agent.close())
        })
    }

    private async verifyHostKey (key: russh.SshPublicKey): Promise<boolean> {
        this.emitServiceMessage('Host key fingerprint:')
        this.emitServiceMessage(colors.white.bgBlack(` ${key.algorithm()} `) + colors.bgBlackBright(' ' + key.fingerprint() + ' '))
        // The name and port the user asked for - also behind a jump host or proxy, where the
        // transport is a forwarded channel: each hop is checked under its own real address,
        // as OpenSSH does with ProxyJump.
        const verdict = await this.knownHosts.verify(
            (this.profile.options.host || '').trim(),
            this.profile.options.port ?? 22,
            key.bytes(),
        )
        for (const message of verdict.messages) {
            this.emitServiceMessage(message.level === 'error' ? colors.black.bgRed(' ! ') + ' ' + colors.red(message.text) : message.text)
        }
        this.hostKeyChangedUnverified = verdict.accepted && verdict.changedKeyUnverified
        if (this.hostKeyChangedUnverified && this.refuseChangedHostKey) {
            this.emitServiceMessage(colors.black.bgRed(' ! ') + ' ' + colors.red(this.translate.instant(_('The host key has changed: this connection does not continue without verification. Connection blocked.'))))
            return false
        }
        return verdict.accepted
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    emitKeyboardInteractivePrompt (prompt: KeyboardInteractivePrompt): void {
        this.logger.info('Keyboard-interactive auth:', prompt.name, prompt.instruction)
        this.emitServiceMessage(colors.bgBlackBright(' ') + ` Keyboard-interactive auth requested: ${prompt.name}`)
        if (prompt.instruction) {
            for (const line of prompt.instruction.split('\n')) {
                this.emitServiceMessage(line)
            }
        }
        this.keyboardInteractivePrompt.next(prompt)
    }

    async handleAuth (): Promise<russh.AuthenticatedSSHClient|null> {
        const subscription = this.ssh.disconnect$.subscribe(() => {
            // Auto auth and >=3 keys found
            if (!this.profile.options.auth && this.allAuthMethods.filter(x => x.type === 'publickey').length >= 3) {
                this.emitServiceMessage('The server has disconnected during authentication.')
                this.emitServiceMessage('This may happen if too many private key authentication attemps are made.')
                this.emitServiceMessage('You can set the specific private key for authentication in the profile settings.')
            }
        })
        try {
            return await this._handleAuth()
        } finally {
            subscription.unsubscribe()
        }
    }

    // eslint-disable-next-line max-statements
    private async _handleAuth (): Promise<russh.AuthenticatedSSHClient|null> {
        this.activePrivateKey = null
        this.savedPassword = undefined
        this.authCancelled = false
        this.triedAuthMethods = []
        this.serverAuthMethods = []

        if (!(this.ssh instanceof russh.SSHClient)) {
            throw new Error('Wrong state for auth handling')
        }

        if (!this.authUsername) {
            throw new Error('No username')
        }

        const noneResult = await this.ssh.authenticateNone(this.authUsername)
        if (noneResult instanceof russh.AuthenticatedSSHClient) {
            return noneResult
        }

        const storedSecretsAllowed = !this.hostKeyChangedUnverified
        if (!storedSecretsAllowed) {
            this.emitServiceMessage(colors.black.bgRed(' ! ') + ' ' + colors.red(this.translate.instant(_('The host key has changed: saved passwords and agent forwarding are not used for this connection.'))))
        }
        let remainingMethods = storedSecretsAllowed ? [...this.allAuthMethods] : withoutStoredSecrets(this.allAuthMethods)
        let methodsLeft = noneResult.remainingMethods
        this.serverAuthMethods = methodsLeft

        // Only a rejection of the stored password itself removes it from the store.
        const forgetRejectedPassword = (failure: { remainingMethods?: string[], partialSuccess?: boolean }) => {
            if (!failure.partialSuccess) {
                this.passwordStorage.deletePassword(this.profile, this.authUsername ?? undefined)
            }
        }

        const updateAuthPlan = (failure: russh.AuthFailure) => {
            const plan = updateAuthPlanAfterFailure(
                remainingMethods,
                failure,
                sshAuthTypeForMethod,
                (authType): AuthMethod|null => authType === 'keyboard-interactive' ? { type: 'keyboard-interactive' } : null,
            )
            remainingMethods = plan.remainingMethods
            if (plan.allowedMethods.length) {
                methodsLeft = plan.allowedMethods
                this.serverAuthMethods = methodsLeft
            }
        }

        while (true) {
            const method = selectNextAuthMethod(remainingMethods, methodsLeft, sshAuthTypeForMethod)

            if (this.previouslyDisconnected || !method) {
                return null
            }

            remainingMethods = remainingMethods.filter(x => x !== method)
            const tried = () => {
                const name = describeAuthMethod(method)
                if (!this.triedAuthMethods.includes(name)) {
                    this.triedAuthMethods.push(name)
                }
            }

            if (method.type === 'saved-password') {
                this.emitServiceMessage(this.translate.instant('Using saved password'))
                tried()
                const result = await this.ssh.authenticateWithPassword(this.authUsername, method.password)
                if (result instanceof russh.AuthenticatedSSHClient) {
                    return result
                }
                forgetRejectedPassword(result)
                updateAuthPlan(result)
            }
            if (method.type === 'prompt-password') {
                const modal = this.ngbModal.open(PromptModalComponent)
                modal.componentInstance.prompt = `Password for ${this.authUsername}@${this.profile.options.host}`
                modal.componentInstance.password = true
                modal.componentInstance.showRememberCheckbox = true
                const prefilledPassword = storedSecretsAllowed ? await this.passwordStorage.loadPassword(this.profile, this.authUsername) : null
                if (prefilledPassword != null) {
                    modal.componentInstance.value = prefilledPassword
                }

                try {
                    const promptResult = await modal.result.catch(() => null)
                    if (promptResult) {
                        if (promptResult.remember) {
                            this.savedPassword = promptResult.value
                        }
                        tried()
                        const result = await this.ssh.authenticateWithPassword(this.authUsername, promptResult.value)
                        if (result instanceof russh.AuthenticatedSSHClient) {
                            return result
                        }
                        this.savedPassword = passwordToRememberAfterFailure(this.savedPassword, result)
                        updateAuthPlan(result)
                    } else {
                        this.authCancelled = true
                        continue
                    }
                } catch {
                    // The attempt did not complete: nothing says this password is right
                    this.savedPassword = undefined
                    continue
                }
            }
            if (method.type === 'publickey') {
                try {
                    const key = await this.loadPrivateKey(method.name, method.contents)
                    this.emitServiceMessage(`Trying private key: ${method.name}`)
                    tried()
                    const result = await this.ssh.authenticateWithKeyPair(this.authUsername, key, null)
                    if (result instanceof russh.AuthenticatedSSHClient) {
                        return result
                    }
                    updateAuthPlan(result)
                } catch (e) {
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                    if (this.previouslyDisconnected) {
                        throw e
                    }
                    const reason = formatSSHError(describeSSHError(e, { stage: 'key' }))
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to load private key ${method.name}: ${reason}`)
                    continue
                }
            }
            if (method.type === 'keyboard-interactive') {
                tried()
                let state: russh.AuthenticatedSSHClient|russh.KeyboardInteractiveAuthenticationState = await this.ssh.startKeyboardInteractiveAuthentication(this.authUsername)
                let savedPasswordUsable = storedSecretsAllowed && method.savedPassword != null
                // True while the last answer sent was the stored password and the server has not moved on
                let savedPasswordSent = false

                while (true) {
                    if (state.state === 'failure') {
                        if (savedPasswordSent) {
                            forgetRejectedPassword(state)
                        }
                        this.savedPassword = passwordToRememberAfterFailure(this.savedPassword, state)
                        updateAuthPlan(state)
                        break
                    }

                    const prompts = state.prompts()

                    let responses: string[] = []
                    // OpenSSH can send a k-i request without prompts
                    // just respond ok to it
                    if (prompts.length > 0) {
                        const prompt = new KeyboardInteractivePrompt(
                            state.name,
                            state.instructions,
                            prompts,
                        )
                        prompt.username = this.authUsername
                        prompt.profile = this.profile
                        prompt.allowStoredPassword = storedSecretsAllowed

                        const passwordOnly = canAnswerRoundWithSavedPassword(prompts)
                        if (savedPasswordSent && passwordOnly) {
                            // Asked for the password again: the stored one was wrong.
                            forgetRejectedPassword({})
                        }
                        savedPasswordSent = false

                        if (savedPasswordUsable && passwordOnly && method.savedPassword != null) {
                            // A round that asks for nothing but the password needs no dialog.
                            this.emitServiceMessage(this.translate.instant('Using saved password'))
                            const saved = method.savedPassword
                            responses = prompts.map(() => saved)
                            savedPasswordUsable = false
                            savedPasswordSent = true
                        } else {
                            // eslint-disable-next-line max-depth
                            if (savedPasswordUsable && method.savedPassword != null) {
                                // eslint-disable-next-line max-depth
                                for (let i = 0; i < prompt.prompts.length; i++) {
                                    // eslint-disable-next-line max-depth
                                    if (prompt.isAPasswordPrompt(i)) {
                                        prompt.responses[i] = method.savedPassword
                                        savedPasswordUsable = false
                                    }
                                }
                            }

                            this.emitKeyboardInteractivePrompt(prompt)

                            // eslint-disable-next-line max-depth
                            try {
                                // eslint-disable-next-line @typescript-eslint/await-thenable
                                responses = await prompt.promise
                            } catch {
                                // Cancel means stop, not "try the next method and prompt again".
                                this.authCancelled = true
                                return null
                            }

                            const passwordIndex = prompt.prompts.findIndex((_p, i) => prompt.isAPasswordPrompt(i))
                            // eslint-disable-next-line max-depth
                            if (passwordIndex >= 0) {
                                // Stored after authentication succeeded, under the resolved user name.
                                // A password asked for again replaces the earlier answer, also when
                                // "remember" is no longer ticked: the earlier one was not accepted.
                                this.savedPassword = prompt.remember && responses[passwordIndex] ? responses[passwordIndex] : undefined
                            }
                        }
                    }

                    state = await this.ssh.continueKeyboardInteractiveAuthentication(responses)

                    if (state instanceof russh.AuthenticatedSSHClient) {
                        return state
                    }
                }
            }
            if (method.type === 'agent') {
                tried()
                try {
                    const result = method.publicKey ? await this.ssh.authenticateWithAgentIdentity(this.authUsername, method, method.publicKey) : await this.ssh.authenticateWithAgent(this.authUsername, method)
                    if (result instanceof russh.AuthenticatedSSHClient) {
                        return result
                    }
                    updateAuthPlan(result)
                } catch (e) {
                    const identitySuffix = method.publicKey ? ` with identity ${method.publicKey.fingerprint()}` : ''
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                    if (this.previouslyDisconnected) {
                        throw e
                    }
                    const reason = formatSSHError(describeSSHError(e, { stage: 'agent' }))
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to authenticate using agent${identitySuffix}: ${reason}`)
                    continue
                }
            }
        }
        return null
    }

    /** Adds a forward to the session and starts it. A forward that fails to start stays listed in the `error` state. */
    async addPortForward (fw: ForwardedPort): Promise<void> {
        if (!this.forwardedPorts.includes(fw)) {
            this.forwardedPorts.push(fw)
            this.forwardsChanged.next()
        }
        await this.startPortForward(fw)
    }

    /** Starts a stopped or failed forward. Rejects with a readable message, also kept in `fw.stats.error`. */
    async startPortForward (fw: ForwardedPort): Promise<void> {
        if (!fw.stats.canStart) {
            return
        }
        fw.stats.transition('start')
        const remote = fw.type === PortForwardType.Remote
        const context = { stage: remote ? 'forward-remote' as const : 'forward-local' as const, bindHost: fw.host, bindPort: fw.port }
        try {
            if (remote) {
                if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                    throw new Error('Cannot add remote port forward before auth')
                }
                const bound = await this.ssh.forwardTCPPort(fw.host, fw.port)
                // The server reports a port only when it picked one (0 was requested).
                fw.boundPort = bound || fw.port
            } else {
                await this.startLocalForward(fw, context)
            }
        } catch (e) {
            const friendly = describeSSHError(e, context)
            const message = formatSSHError(friendly)
            fw.stats.transition('failed', message)
            // eslint-disable-next-line @typescript-eslint/no-base-to-string
            this.logger.error(`Failed to forward port ${fw}: ${e}`)
            throw new SSHConnectionError(message, { kind: friendly.kind, context, cause: e })
        }
        if (fw.stats.state !== 'starting') {
            // Stopped or removed while it was starting
            await this.releaseForward(fw)
            return
        }
        fw.stats.transition('started')
        this.logger.info(`Forwarded ${fw}`)
    }

    private async startLocalForward (fw: ForwardedPort, context: { bindHost: string, bindPort: number }): Promise<void> {
        await fw.startLocalListener(async (accept, reject, sourceAddress, sourcePort, targetAddress, targetPort) => {
            this.logger.info(`New connection on ${fw}`)
            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                this.logger.error(`Connection while unauthenticated on ${fw}`)
                reject()
                return
            }
            // eslint-disable-next-line @typescript-eslint/init-declarations
            let channel: russh.Channel
            try {
                channel = await this.ssh.activateChannel(await this.ssh.openTCPForwardChannel({
                    addressToConnectTo: targetAddress,
                    portToConnectTo: targetPort,
                    originatorAddress: sourceAddress ?? '127.0.0.1',
                    originatorPort: sourcePort ?? 0,
                }))
            } catch (err) {
                const reason = formatSSHError(describeSSHError(err, { stage: 'forward-connection', host: targetAddress, port: targetPort }))
                this.logger.warn(`Remote has rejected the forwarded connection to ${targetAddress}:${targetPort} via ${fw}: ${reason}`)
                reject()
                return
            }
            // The forward may have been stopped while the channel was opening.
            const socket = fw.stats.state === 'listening' ? accept() : undefined
            if (!socket) {
                reject()
                channel.close().catch(() => null)
                return
            }

            this.setupSocketChannelEvents(channel, socket, 'Local forward', fw)
        }, error => {
            // The listener failed after it had started (e.g. the interface went away).
            fw.stopLocalListener()
            fw.stats.transition('failed', formatSSHError(describeSSHError(error, { stage: 'forward-local', ...context })))
            this.logger.error(`Listener for ${fw} failed`, error)
        })
    }

    private async releaseForward (fw: ForwardedPort): Promise<void> {
        if (fw.type === PortForwardType.Remote) {
            const port = fw.boundPort
            fw.boundPort = null
            if (port !== null && this.ssh instanceof russh.AuthenticatedSSHClient && this.open) {
                try {
                    await this.ssh.stopForwardingTCPPort(fw.host, port)
                } catch (err) {
                    // eslint-disable-next-line @typescript-eslint/no-base-to-string
                    this.logger.warn(`Could not cancel remote forward ${fw}: ${err}`)
                }
            }
            fw.signalStopped()
        } else {
            fw.stopLocalListener()
        }
    }

    /** Stops a forward: closes its listener and its open connections, but keeps it in the list. */
    async stopPortForward (fw: ForwardedPort): Promise<void> {
        const wasStarting = fw.stats.state === 'starting'
        fw.stats.transition('stop')
        if (!wasStarting) {
            // A forward that is still starting is released by startPortForward() once it knows the outcome.
            await this.releaseForward(fw)
        }
        this.logger.info(`Stopped forwarding ${fw}`)
    }

    async removePortForward (fw: ForwardedPort): Promise<void> {
        await this.stopPortForward(fw)
        this.forwardedPorts = this.forwardedPorts.filter(x => x !== fw)
        this.forwardsChanged.next()
    }

    /**
     * Forwards that were added at runtime and existed when this session ended.
     * Returned once, so that of several tabs sharing the session only one re-creates them.
     */
    takeRestorableForwards (): RestorableForward[] {
        return this.restorableForwards.splice(0)
    }

    /** Re-creates runtime forwards of a previous session of the same tab. */
    restoreForwards (forwards: RestorableForward[]): void {
        for (const item of forwards) {
            if (this.forwardedPorts.some(x => sameForwardBinding(x, item.config))) {
                continue
            }
            const fw = Object.assign(new ForwardedPort(), item.config)
            fw.adHoc = true
            if (!item.active) {
                this.forwardedPorts.push(fw)
                this.forwardsChanged.next()
                continue
            }
            this.addPortForward(fw).then(() => {
                this.emitServiceMessage(`Restored port forward ${fw}`)
            }, () => {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Could not restore port forward ${fw}: ${fw.stats.error}`)
            })
        }
    }

    async destroy (): Promise<void> {
        if (this.destroyed) {
            return
        }
        // Shells and jump sessions can re-enter teardown from willDestroy.
        this.destroyed = true
        this.open = false
        this.logger.info('Destroying')
        this.willDestroy.next()
        this.willDestroy.complete()
        this.serviceMessage.complete()
        this.forwardsChanged.next()
        this.forwardsChanged.complete()
        // `ssh` is only assigned once start() has connected
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!this.previouslyDisconnected && this.ssh) {
            try {
                await this.ssh.disconnect()
            } catch (error) {
                this.logger.error('Could not disconnect SSH session', error)
            }
        }
        this.proxyCommand?.stop()
    }

    async openShellChannel (options: SSHShellChannelOptions): Promise<russh.Channel> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open shell channel before auth')
        }
        const ch = await this.ssh.activateChannel(await this.ssh.openSessionChannel())
        await requestShellPTY(ch, options)
        if (options.x11) {
            this.x11Requested = true
            await ch.requestX11Forwarding({
                singleConnection: false,
                authProtocol: 'MIT-MAGIC-COOKIE-1',
                authCookie: crypto.randomBytes(16).toString('hex'),
                screenNumber: 0,
            })
        }
        if (this.profile.options.agentForward && !this.hostKeyChangedUnverified) {
            await ch.requestAgentForwarding()
        }
        if (options.remoteCommand) {
            // exec on the PTY: nothing is typed into a shell or lands in its history
            await ch.requestExec(options.remoteCommand)
        } else {
            await ch.requestShell()
        }
        return ch
    }

    /**
     * Open a session channel and run a single command, without a PTY.
     * Useful for clients that need to run a command without starting a shell.
     */
    async openExecChannel (command: string): Promise<russh.Channel> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open an exec channel before auth')
        }
        const ch = await this.ssh.activateChannel(await this.ssh.openSessionChannel())
        await ch.requestExec(command)
        return ch
    }

    private setupSocketChannelEvents (channel: russh.Channel, socket: Socket, logPrefix: string, forward?: ForwardedPort): void {
        // Stopping a forward closes its connections as well, not only its listener.
        const closing = forward ? merge(this.willDestroy$, forward.stopped$) : this.willDestroy$
        const stats: BridgeStats|undefined = forward?.stats
        bridgeSocketToChannel(channel, socket, this.logger, logPrefix, closing, stats)
    }

    async loadPrivateKey (name: string, privateKeyContents: Buffer): Promise<russh.KeyPair> {
        this.activePrivateKey = await this.loadPrivateKeyWithPassphraseMaybe(privateKeyContents.toString())
        return this.activePrivateKey
    }

    async loadPrivateKeyWithPassphraseMaybe (privateKey: string): Promise<russh.KeyPair> {
        const keyHash = crypto.createHash('sha512').update(privateKey).digest('hex')

        privateKey = privateKey.replaceAll('EC PRIVATE KEY', 'PRIVATE KEY')

        let triedSavedPassphrase = false
        let passphrase: string|null = null
        while (true) {
            try {
                return await russh.KeyPair.parse(privateKey, passphrase ?? undefined)
            } catch (e) {
                if (!triedSavedPassphrase) {
                    passphrase = await this.passwordStorage.loadPrivateKeyPassword(keyHash)
                    triedSavedPassphrase = true
                    continue
                }
                if ([
                    'Error: Keys(KeyIsEncrypted)',
                    'Error: Keys(SshKey(Ppk(Encrypted)))',
                    'Error: Keys(SshKey(Ppk(IncorrectMac)))',
                    'Error: Keys(SshKey(Crypto))',
                ].includes(e.toString())) {
                    await this.passwordStorage.deletePrivateKeyPassword(keyHash)

                    const modal = this.ngbModal.open(PromptModalComponent)
                    modal.componentInstance.prompt = 'Private key passphrase'
                    modal.componentInstance.password = true
                    modal.componentInstance.showRememberCheckbox = true

                    const result = await modal.result.catch(() => {
                        throw new Error('Passphrase prompt cancelled')
                    })

                    passphrase = result?.value
                    if (passphrase && result.remember) {
                        this.passwordStorage.savePrivateKeyPassword(keyHash, passphrase)
                    }
                } else {
                    const friendly = describeSSHError(e, { stage: 'key' })
                    this.notifications.error(friendly.message, [friendly.hint, friendly.detail].filter(x => !!x).join(' - '))
                    throw e
                }
            }
        }
    }

    ref (): void {
        this.refCount++
    }

    unref (): void {
        this.refCount--
        if (this.refCount === 0) {
            this.destroy()
        }
    }
}
