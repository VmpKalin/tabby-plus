import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFile } from 'child_process'
import { Injectable, NgZone } from '@angular/core'
import { Observable, Subject, Subscription, debounceTime } from 'rxjs'
import { AppService, BaseTabComponent, HostAppService, LogService, Logger, PartialProfile, Platform, Profile, ProfilesService, SplitTabComponent } from 'tabby-core'
import { SSHProfile, SSHSession, SSHTabComponent } from 'tabby-ssh'
import {
    TmuxListResult,
    decodeWslOutput,
    parseTmuxListOutput,
    parseWslDistroList,
    resolveProfileTmuxSession,
    sshHostKey,
    tmuxAttachArgs,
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

interface ExecResult {
    stdout: string
    stderr: string
}

interface LiveHost {
    host: TmuxHost
    run: (tmuxArgs: string[]) => Promise<ExecResult>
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
    private logger: Logger

    constructor (
        private app: AppService,
        private hostApp: HostAppService,
        private profiles: ProfilesService,
        private zone: NgZone,
        log: LogService,
    ) {
        this.logger = log.create('tmux')
        // Outside the zone so an idle timer does not run change detection twice a minute
        this.zone.runOutsideAngular(() => {
            setInterval(() => {
                if (this.discoverSSHHosts().length) {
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

    /**
     * Queries every connected SSH host (over its existing connection), the running WSL distros
     * and the local tmux. Never rejects; concurrent calls share one run.
     */
    refresh (): Promise<void> {
        if (!this.refreshPromise) {
            this.refreshPromise = this.doRefresh()
                .catch(error => this.logger.warn('Refresh failed', error))
                .finally(() => {
                    this.refreshPromise = null
                    this.emitChanged()
                })
        }
        return this.refreshPromise
    }

    async createSession (hostId: string, name: string): Promise<string> {
        const sessionName = validateTmuxSessionName(name)
        await this.runChecked(hostId, tmuxCreateArgs(sessionName))
        this.refresh()
        return sessionName
    }

    async renameSession (hostId: string, sessionName: string, newName: string): Promise<string> {
        const validName = validateTmuxSessionName(newName)
        if (validName === sessionName) {
            return validName
        }
        const host = this.requireHost(hostId)
        const attachedTabs = this.findAttachedTabs(hostId, sessionName)
        await this.runChecked(hostId, tmuxRenameArgs(sessionName, validName))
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
        this.refresh()
        return validName
    }

    async killSession (hostId: string, sessionName: string): Promise<void> {
        await this.runChecked(hostId, tmuxKillArgs(sessionName))
        this.refresh()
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
        setTimeout(() => this.refresh(), 1500)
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
            if (hosts.has(id)) {
                continue
            }
            const options = tab.profile.options
            let label = options.user ? `${options.user}@${options.host}` : options.host
            if (options.port && options.port !== 22) {
                label += `:${options.port}`
            }
            hosts.set(id, {
                host: { id, kind: 'ssh', label, detail: tab.profile.name },
                run: args => this.execOverSSH(session, tmuxShellCommand(args)),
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

    /** For commands that print nothing on success: any output is the error */
    private async runChecked (hostId: string, args: string[]): Promise<void> {
        const host = this.requireHost(hostId)
        const result = await host.run(args)
        const message = `${result.stderr}\n${result.stdout}`.split('\n').map(x => x.trim()).find(x => !!x)
        if (message) {
            throw new Error(message)
        }
    }

    private async doRefresh (): Promise<void> {
        this.localHosts = await this.discoverLocalHosts()
        const hosts = this.liveHosts()
        const previous = this.states
        this.states = hosts.map(({ host }) => {
            const known = previous.find(x => x.host.id === host.id)
            return known
                ? { ...known, host, loading: true }
                : { host, status: 'ok', sessions: [], loading: true, updatedAt: 0 }
        })
        this.emitChanged()

        await Promise.all(hosts.map(async live => {
            let result: TmuxListResult = { status: 'error', sessions: [] }
            try {
                const output = await live.run(tmuxListArgs())
                result = parseTmuxListOutput(output.stdout, output.stderr)
            } catch (error) {
                result = { status: 'error', sessions: [], message: error?.message ?? String(error) }
            }
            result.sessions.sort((a, b) => b.lastActivity - a.lastActivity || a.name.localeCompare(b.name))
            this.states = this.states.map(x => x.host.id === live.host.id ? { ...result, host: live.host, loading: false, updatedAt: Date.now() } : x)
            this.emitChanged()
        }))
    }

    private dropVanishedSSHHosts (): void {
        const connected = new Set(this.discoverSSHHosts().map(x => x.host.id))
        const remaining = this.states.filter(x => x.host.kind !== 'ssh' || connected.has(x.host.id))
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
                resolve({ stdout: decode(stdout), stderr: decode(stderr), raw: stdout })
            })
        })
    }
}
