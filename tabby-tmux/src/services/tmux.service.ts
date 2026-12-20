import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFile } from 'child_process'
import { Injectable, NgZone } from '@angular/core'
import { Observable, Subject, Subscription, debounceTime } from 'rxjs'
import { AppService, BaseTabComponent, ConfigService, HostAppService, LogService, Logger, PartialProfile, Platform, Profile, ProfilesService, SplitTabComponent } from 'tabby-core'
import { SSHProfile, SSHSession, SSHTabComponent } from 'tabby-ssh'
import {
    TmuxListResult,
    checkedCommandError,
    decodeWslOutput,
    isAutoRefreshPaused,
    parseTmuxListOutput,
    parseWslDistroList,
    resolveProfileTmuxSession,
    sshHostKey,
    tmuxAttachArgs,
    tmuxCheckedShellCommand,
    tmuxCreateArgs,
    tmuxKillArgs,
    tmuxListArgs,
    tmuxRenameArgs,
    tmuxShellCommand,
    validateTmuxSessionName,
    wslTmuxArgs,
} from '../tmux'

/** A machine whose tmux server we can talk to without logging in anywhere */
export interface TmuxHost {
    /** Stable across refreshes: `ssh:user@host:22`, `wsl:Ubuntu`, `local` */
    id: string
    kind: 'ssh' | 'wsl' | 'local'
    label: string
    /** Profile name for SSH hosts */
    detail?: string
}

export interface TmuxHostState extends TmuxListResult {
    host: TmuxHost
    loading: boolean
    /** Epoch milliseconds of the last finished query, 0 before the first one */
    updatedAt: number
}

export interface TmuxRefreshOptions {
    /** The user asked for it: hosts that are otherwise left alone are queried again */
    manual?: boolean
    /** Only this host, after something was done on it */
    hostId?: string
}

interface ExecResult {
    stdout: string
    stderr: string
    /** Only where the transport reports one (local and WSL, not SSH) */
    exitCode?: number
}

interface LiveHost {
    host: TmuxHost
    /** @param checked the command prints nothing on success; see checkedCommandError() */
    run: (tmuxArgs: string[], checked?: boolean) => Promise<ExecResult>
    /** The SSH connection `run` goes through */
    source?: SSHSession
    /** Profile for a new tab attached to `sessionName` */
    attachProfile: (sessionName: string) => PartialProfile<Profile>
}

// A dead link must not keep the switcher's data stale for long, a slow one should still answer
const EXEC_TIMEOUT_MS = 8000
const POLL_INTERVAL_MS = 30000

// tmux from Homebrew or a manual install is often missing from the PATH of a GUI app
const EXTRA_TMUX_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/home/linuxbrew/.linuxbrew/bin']

function plainCopy<T> (value: T): T {
    // The same way a recovery token flattens a tab's profile (a ConfigProxy) into plain data
    return JSON.parse(JSON.stringify(value))
}

@Injectable({ providedIn: 'root' })
export class TmuxService {
    /** Fires whenever `getStates()` would return something new */
    get changed$ (): Observable<void> { return this.changed }
    get refreshing (): boolean { return !!this.refreshPromise }

    private changed = new Subject<void>()
    private states: TmuxHostState[] = []
    private refreshPromise: Promise<void> | null = null
    private localHosts: LiveHost[] = []
    /** The SSH connection each listed state came from, by host id */
    private sources = new Map<string, SSHSession>()
    private watchers = 0
    private logger: Logger

    constructor (
        private app: AppService,
        private config: ConfigService,
        private hostApp: HostAppService,
        private profiles: ProfilesService,
        private zone: NgZone,
        log: LogService,
    ) {
        this.logger = log.create('tmux')
        // Outside the zone so an idle timer does not run change detection twice a minute
        this.zone.runOutsideAngular(() => {
            setInterval(() => {
                // Only while a panel is on screen: nobody is looking at the result otherwise
                if (this.watchers > 0 && this.discoverSSHHosts().length) {
                    this.refresh()
                }
            }, POLL_INTERVAL_MS)
        })
        this.app.tabsChanged$.pipe(debounceTime(500)).subscribe(() => this.dropVanishedSSHHosts())
    }

    /** Cached result of the last refresh; never blocks */
    getStates (): TmuxHostState[] {
        return this.states
    }

    /** Off: nothing is asked of any host until the user presses Refresh or acts on a session */
    get backgroundPolling (): boolean {
        return this.config.store.tmux?.backgroundPolling !== false
    }

    /**
     * Tells the service that its data is on screen, which is what keeps the periodic refresh
     * going. Returns the function that ends it.
     */
    watch (): () => void {
        this.watchers++
        let released = false
        return () => {
            if (!released) {
                released = true
                this.watchers--
            }
        }
    }

    /**
     * Queries the connected SSH hosts (over their existing connections), the running WSL distros
     * and the local tmux. Never rejects; concurrent automatic calls share one run.
     *
     * Without options it is an automatic refresh: it does nothing when background polling is
     * turned off and skips SSH hosts that answered "no tmux" or with an error, see
     * isAutoRefreshPaused().
     */
    refresh (options: TmuxRefreshOptions = {}): Promise<void> {
        const automatic = !options.manual && !options.hostId
        if (automatic && !this.backgroundPolling) {
            return Promise.resolve()
        }
        if (automatic && this.refreshPromise) {
            return this.refreshPromise
        }
        const run: Promise<void> = (this.refreshPromise ?? Promise.resolve())
            .then(() => this.doRefresh(options))
            .catch(error => this.logger.warn('Refresh failed', error))
            .finally(() => {
                if (this.refreshPromise === run) {
                    this.refreshPromise = null
                }
                this.emitChanged()
            })
        this.refreshPromise = run
        return run
    }

    async createSession (hostId: string, name: string): Promise<string> {
        const sessionName = validateTmuxSessionName(name)
        await this.runChecked(this.requireHost(hostId), tmuxCreateArgs(sessionName))
        this.refresh({ hostId })
        return sessionName
    }

    async renameSession (hostId: string, sessionName: string, newName: string): Promise<string> {
        const validName = validateTmuxSessionName(newName)
        if (validName === sessionName) {
            return validName
        }
        const host = this.requireListedHost(hostId)
        const attachedTabs = this.findAttachedTabs(hostId, sessionName)
        await this.runChecked(host, tmuxRenameArgs(sessionName, validName))
        // A tab attached to the session keeps the name in its profile and would re-create the
        // old name on its next reconnect or after a restart. Only the tab's own copy is replaced,
        // never the saved profile.
        for (const tab of attachedTabs) {
            const current = plainCopy((tab as any).profile)
            const target = host.attachProfile(validName)
            ;(tab as any).profile = this.profiles.getConfigProxyForProfile({
                ...current,
                options: { ...current.options, ...host.host.kind === 'ssh' ? { tmuxSession: validName } : { args: (target.options as any).args } },
            })
        }
        this.refresh({ hostId })
        return validName
    }

    async killSession (hostId: string, sessionName: string): Promise<void> {
        await this.runChecked(this.requireListedHost(hostId), tmuxKillArgs(sessionName))
        this.refresh({ hostId })
    }

    /** Focuses the tab that is already attached to the session, or opens a new one */
    async attach (hostId: string, sessionName: string): Promise<void> {
        const existing = this.findAttachedTabs(hostId, sessionName)[0] as BaseTabComponent | undefined
        if (existing) {
            this.focusTab(existing)
            return
        }
        const host = this.requireHost(hostId)
        await this.profiles.openNewTabForProfile(host.attachProfile(sessionName))
        // Give tmux a moment to register the new client before the "attached" flag is re-read
        setTimeout(() => this.refresh({ hostId }), 1500)
    }

    isAttachedInTab (hostId: string, sessionName: string): boolean {
        return this.findAttachedTabs(hostId, sessionName).length > 0
    }

    private emitChanged (): void {
        this.zone.run(() => this.changed.next())
    }

    private allTabs (): BaseTabComponent[] {
        const result: BaseTabComponent[] = []
        for (const tab of this.app.tabs) {
            if (tab instanceof SplitTabComponent) {
                result.push(...tab.getAllTabs())
            } else {
                result.push(tab)
            }
        }
        return result
    }

    private focusTab (tab: BaseTabComponent): void {
        const parent = this.app.getParentTab(tab)
        this.app.selectTab(parent ?? tab)
        parent?.focus(tab)
    }

    private hostIdForSSHProfile (profile: SSHProfile): string {
        return `ssh:${sshHostKey(profile.options)}`
    }

    private discoverSSHHosts (): LiveHost[] {
        const hosts = new Map<string, LiveHost>()
        for (const tab of this.allTabs()) {
            if (!(tab instanceof SSHTabComponent)) {
                continue
            }
            const session = tab.sshSession
            if (!session?.open) {
                continue
            }
            const id = this.hostIdForSSHProfile(tab.profile)
            // Two tabs with the same id are not necessarily on the same machine (load balancer,
            // proxy command). The connection the listed sessions came from is the one to keep
            // using; any other only stands in until the next refresh.
            if (hosts.has(id) && this.sources.get(id) !== session) {
                continue
            }
            const options = tab.profile.options
            let label = options.user ? `${options.user}@${options.host}` : options.host
            if (options.port && options.port !== 22) {
                label += `:${options.port}`
            }
            hosts.set(id, {
                host: { id, kind: 'ssh', label, detail: tab.profile.name },
                source: session,
                run: (args, checked) => this.execOverSSH(session, checked ? tmuxCheckedShellCommand(args) : tmuxShellCommand(args)),
                // The same profile with one option overridden. With "reuse session" on (the default)
                // the new tab is another channel on the connection that is already open.
                attachProfile: sessionName => {
                    const profile = plainCopy(tab.profile) as PartialProfile<SSHProfile>
                    return {
                        ...profile,
                        options: {
                            ...profile.options,
                            tmuxSession: sessionName,
                            // The directory of the tab we copied from means nothing inside tmux
                            cwd: null,
                        },
                    }
                },
            })
        }
        return [...hosts.values()]
    }

    private async discoverLocalHosts (): Promise<LiveHost[]> {
        const hosts: LiveHost[] = []
        if (this.hostApp.platform === Platform.Windows) {
            const wsl = path.join(process.env.windir ?? 'C:\\Windows', 'System32', 'wsl.exe')
            // Only distros that are already running: asking a stopped one would boot it
            const listing = await this.execLocal(wsl, ['--list', '--running', '--quiet'], true).catch(() => null)
            for (const distro of listing ? parseWslDistroList(listing.raw) : []) {
                hosts.push({
                    host: { id: `wsl:${distro}`, kind: 'wsl', label: `WSL: ${distro}` },
                    run: args => this.execLocal(wsl, wslTmuxArgs(distro, args), true),
                    attachProfile: sessionName => ({
                        type: 'local',
                        name: `${distro}: ${sessionName}`,
                        options: {
                            command: wsl,
                            args: wslTmuxArgs(distro, tmuxAttachArgs(sessionName)),
                            cwd: os.homedir(),
                        },
                    } as PartialProfile<Profile>),
                })
            }
        } else if (this.hostApp.platform === Platform.Linux || this.hostApp.platform === Platform.macOS) {
            const tmux = await this.findLocalTmux()
            if (tmux) {
                hosts.push({
                    host: { id: 'local', kind: 'local', label: os.hostname() },
                    run: args => this.execLocal(tmux, args, false),
                    attachProfile: sessionName => ({
                        type: 'local',
                        name: `tmux: ${sessionName}`,
                        options: {
                            command: tmux,
                            args: tmuxAttachArgs(sessionName),
                            cwd: os.homedir(),
                        },
                    } as PartialProfile<Profile>),
                })
            }
        }
        return hosts
    }

    private async findLocalTmux (): Promise<string | null> {
        const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...EXTRA_TMUX_DIRS].filter(x => !!x)
        for (const dir of dirs) {
            const candidate = path.join(dir, 'tmux')
            try {
                await fs.promises.access(candidate, fs.constants.X_OK)
                return candidate
            } catch { }
        }
        return null
    }

    private liveHosts (): LiveHost[] {
        return [...this.discoverSSHHosts(), ...this.localHosts]
    }

    private requireHost (hostId: string): LiveHost {
        const host = this.liveHosts().find(x => x.host.id === hostId)
        if (!host) {
            throw new Error('This host is not connected any more')
        }
        return host
    }

    /**
     * For kill and rename, which act on a session picked from the list: the list has to have
     * come from the very connection the command is about to go through. Another tab that merely
     * has the same address may be a different machine with a session of the same name.
     */
    private requireListedHost (hostId: string): LiveHost {
        const host = this.requireHost(hostId)
        if (host.host.kind === 'ssh' && this.sources.get(hostId) !== host.source) {
            throw new Error('The connection this list came from is closed. Refresh the list and try again')
        }
        return host
    }

    /** For commands that print nothing on success */
    private async runChecked (host: LiveHost, args: string[]): Promise<void> {
        const message = checkedCommandError(await host.run(args, true))
        if (message) {
            throw new Error(message)
        }
    }

    private async doRefresh (options: TmuxRefreshOptions): Promise<void> {
        this.localHosts = await this.discoverLocalHosts()
        const hosts = this.liveHosts()
        const previous = this.states
        const queried = hosts.filter(live => {
            if (options.hostId) {
                return live.host.id === options.hostId
            }
            const known = previous.find(x => x.host.id === live.host.id)
            // A new connection to the same address gets one question of its own
            const sameSource = this.sources.get(live.host.id) === live.source
            if (options.manual === true || !known?.updatedAt || !sameSource) {
                return true
            }
            return !isAutoRefreshPaused(live.host.kind, known.status)
        })
        this.states = hosts.map(live => {
            const host = live.host
            const loading = queried.includes(live)
            const known = previous.find(x => x.host.id === host.id)
            return known
                ? { ...known, host, loading }
                : { host, status: 'ok', sessions: [], loading, updatedAt: 0 }
        })
        this.emitChanged()

        await Promise.all(queried.map(async live => {
            let result: TmuxListResult = { status: 'error', sessions: [] }
            try {
                const output = await live.run(tmuxListArgs())
                result = parseTmuxListOutput(output.stdout, output.stderr)
            } catch (error) {
                result = { status: 'error', sessions: [], message: error?.message ?? String(error) }
            }
            result.sessions.sort((a, b) => b.lastActivity - a.lastActivity || a.name.localeCompare(b.name))
            if (live.source) {
                this.sources.set(live.host.id, live.source)
            }
            this.states = this.states.map(x => x.host.id === live.host.id ? { ...result, host: live.host, loading: false, updatedAt: Date.now() } : x)
            this.emitChanged()
        }))
    }

    private dropVanishedSSHHosts (): void {
        const connected = new Set(this.discoverSSHHosts().map(x => x.host.id))
        const remaining = this.states.filter(x => x.host.kind !== 'ssh' || connected.has(x.host.id))
        for (const id of [...this.sources.keys()]) {
            if (!connected.has(id)) {
                this.sources.delete(id)
            }
        }
        if (remaining.length !== this.states.length) {
            this.states = remaining
            this.emitChanged()
        }
    }

    private findAttachedTabs (hostId: string, sessionName: string): BaseTabComponent[] {
        const local = this.localHosts.find(x => x.host.id === hostId)
        const localArgs = local ? (local.attachProfile(sessionName).options as any).args as string[] : null
        return this.allTabs().filter(tab => {
            if (tab instanceof SSHTabComponent) {
                return !!tab.session?.open &&
                    this.hostIdForSSHProfile(tab.profile) === hostId &&
                    resolveProfileTmuxSession(tab.profile.options.tmuxSession) === sessionName
            }
            // tabby-local's terminal tab, recognised by its profile so this plugin does not need the class
            const anyTab = tab as any
            if (localArgs && anyTab.profile?.type === 'local' && anyTab.session?.open) {
                const args: unknown = anyTab.profile.options?.args
                return Array.isArray(args) && args.length === localArgs.length && args.every((x, i) => x === localArgs[i])
            }
            return false
        })
    }

    private execOverSSH (session: SSHSession, command: string): Promise<ExecResult> {
        return new Promise<ExecResult>((resolve, reject) => {
            const subscriptions = new Subscription()
            let channel: Awaited<ReturnType<SSHSession['openExecChannel']>> | null = null
            let done = false
            let timer: ReturnType<typeof setTimeout> | null = null
            const finish = (fn: () => void) => {
                if (done) {
                    return
                }
                done = true
                if (timer) {
                    clearTimeout(timer)
                }
                // Deferred: a buffered close event can arrive while subscribe() is still running
                setTimeout(() => subscriptions.unsubscribe())
                fn()
            }
            timer = setTimeout(() => {
                channel?.close().catch(() => null)
                finish(() => reject(new Error('Timed out')))
            }, EXEC_TIMEOUT_MS)

            session.openExecChannel(command).then(ch => {
                if (done) {
                    ch.close().catch(() => null)
                    return
                }
                channel = ch
                const stdout: Buffer[] = []
                const stderr: Buffer[] = []
                subscriptions.add(ch.data$.subscribe(data => stdout.push(Buffer.from(data))))
                subscriptions.add(ch.extendedData$.subscribe(([, data]) => stderr.push(Buffer.from(data))))
                subscriptions.add(ch.closed$.subscribe(() => {
                    // Output can still be in flight when the close event is delivered
                    setTimeout(() => finish(() => resolve({
                        stdout: Buffer.concat(stdout).toString('utf8'),
                        stderr: Buffer.concat(stderr).toString('utf8'),
                    })), 50)
                }))
            }, error => finish(() => reject(error)))
        })
    }

    private execLocal (command: string, args: string[], viaWsl: boolean): Promise<ExecResult & { raw: Buffer }> {
        return new Promise((resolve, reject) => {
            execFile(command, args, { encoding: 'buffer', timeout: EXEC_TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
                if (error && (error as { code?: unknown }).code === 'ENOENT') {
                    reject(new Error(`${path.basename(command)} was not found`))
                    return
                }
                if (error?.killed) {
                    reject(new Error('Timed out'))
                    return
                }
                // A non-zero exit is normal (no server running); the text tells the cases apart.
                // wsl.exe reports its own errors in UTF-16 while tmux inside writes UTF-8.
                const decode = (data: Buffer) => viaWsl ? decodeWslOutput(data) : data.toString('utf8')
                const code: unknown = (error as { code?: unknown } | null)?.code
                resolve({ stdout: decode(stdout), stderr: decode(stderr), raw: stdout, exitCode: error ? typeof code === 'number' ? code : 1 : 0 })
            })
        })
    }
}
