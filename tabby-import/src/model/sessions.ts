/**
 * Finds interactive shells that run in other terminal applications, from a process listing.
 * Pure logic: no process is started here, so it can be unit-tested with canned listings.
 */

export interface ProcessRow {
    pid: number
    ppid: number
    /** Controlling terminal (`ttys004`, `pts/3`); empty when the process has none or on Windows */
    tty: string
    /** `ps` state flags; a `+` marks the foreground process group of the terminal */
    stat: string
    /** Executable path or name; login shells are reported as `-zsh` */
    comm: string
}

export interface ExternalSession {
    /** PID of the shell */
    pid: number
    tty: string
    /** `zsh`, `bash`, `pwsh`… */
    shell: string
    /** Application the terminal belongs to (`Terminal`, `iTerm2`, `Code`, `WindowsTerminal`…) */
    hostApp: string
    /** Name of the program in the foreground of that terminal, when it is not the shell itself */
    foreground?: string
}

const UNIX_SHELLS = ['zsh', 'bash', 'fish', 'sh', 'dash', 'ksh', 'tcsh', 'csh', 'nu', 'pwsh', 'xonsh', 'elvish']
const WINDOWS_SHELLS = ['powershell', 'pwsh', 'cmd', 'bash', 'wsl', 'nu', 'zsh', 'fish']
/** Windows has no controlling terminal to go by, so a shell counts only under one of these */
const WINDOWS_TERMINAL_HOSTS = [
    'windowsterminal', 'openconsole', 'explorer', 'code', 'conemu', 'conemu64', 'conemuc', 'conemuc64',
    'alacritty', 'wezterm-gui', 'mintty', 'hyper', 'tabby', 'cmder', 'fluentterminal', 'rider64', 'idea64',
]
/** Wrappers between the terminal application and the shell that say nothing about either */
const WRAPPERS = ['login', 'sudo', 'su', 'script', 'env', 'conhost', 'openconsole']

/** `-zsh`, `/bin/zsh`, `(zsh)`, `C:\…\pwsh.exe` → `zsh` / `pwsh` */
export function programName (comm: string): string {
    let name = comm.trim().replace(/^\((.*)\)$/, '$1')
    name = name.split(/[\\/]/).pop() ?? name
    return name.replace(/^-/, '').replace(/\.exe$/i, '')
}

/** Parses `ps -axo pid=,ppid=,tty=,stat=,comm=` */
export function parsePs (output: string): ProcessRow[] {
    const rows: ProcessRow[] = []
    for (const line of output.split('\n')) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+?)\s*$/.exec(line)
        if (!match) {
            continue
        }
        const tty = ['?', '??', '-'].includes(match[3]) ? '' : match[3]
        rows.push({ pid: parseInt(match[1]), ppid: parseInt(match[2]), tty, stat: match[4], comm: match[5] })
    }
    return rows
}

/** Parses the JSON printed by `Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,Name | ConvertTo-Json` */
export function parseWindowsProcesses (json: string): ProcessRow[] {
    let parsed: unknown = null
    try {
        parsed = JSON.parse(json)
    } catch {
        return []
    }
    const list = Array.isArray(parsed) ? parsed : [parsed]
    const rows: ProcessRow[] = []
    for (const item of list) {
        if (item && typeof item.ProcessId === 'number' && typeof item.Name === 'string') {
            rows.push({ pid: item.ProcessId, ppid: Number(item.ParentProcessId) || 0, tty: '', stat: '', comm: item.Name })
        }
    }
    return rows
}

function ancestors (row: ProcessRow, byPid: Map<number, ProcessRow>): ProcessRow[] {
    const chain: ProcessRow[] = []
    const seen = new Set<number>([row.pid])
    let current = byPid.get(row.ppid)
    while (current && !seen.has(current.pid)) {
        chain.push(current)
        seen.add(current.pid)
        current = byPid.get(current.ppid)
    }
    return chain
}

function hostAppOf (chain: ProcessRow[]): string {
    for (const process of chain) {
        // macOS: /Applications/iTerm.app/Contents/MacOS/iTerm2 → the bundle name
        const bundle = /\/([^/]+)\.app\//.exec(process.comm)
        if (bundle) {
            return bundle[1]
        }
    }
    for (const process of chain) {
        const name = programName(process.comm)
        if (process.pid > 1 && !WRAPPERS.includes(name.toLowerCase()) && !UNIX_SHELLS.includes(name)) {
            return name
        }
    }
    return ''
}

/**
 * @param ownPids processes of this application; anything started below them is one of its own
 *                tabs (or a helper it spawned) and is left out
 */
export function findSessions (rows: ProcessRow[], ownPids: number[], platform: string = process.platform): ExternalSession[] {
    const byPid = new Map(rows.map(row => [row.pid, row]))
    const own = new Set(ownPids)
    const isOwn = (row: ProcessRow, chain: ProcessRow[]) => own.has(row.pid) || chain.some(x => own.has(x.pid))
    const sessions: ExternalSession[] = []

    if (platform === 'win32') {
        for (const row of rows) {
            const shell = programName(row.comm).toLowerCase()
            if (!WINDOWS_SHELLS.includes(shell)) {
                continue
            }
            const chain = ancestors(row, byPid)
            const parentName = chain.length ? programName(chain[0].comm).toLowerCase() : ''
            // A shell started by another shell is part of that one's session
            if (WINDOWS_SHELLS.includes(parentName) || isOwn(row, chain)) {
                continue
            }
            const host = chain.find(x => WINDOWS_TERMINAL_HOSTS.includes(programName(x.comm).toLowerCase()))
            if (!host) {
                continue
            }
            sessions.push({ pid: row.pid, tty: '', shell, hostApp: programName(host.comm) })
        }
        return sessions
    }

    const byTty = new Map<string, ProcessRow[]>()
    for (const row of rows) {
        if (row.tty) {
            byTty.set(row.tty, [...byTty.get(row.tty) ?? [], row])
        }
    }
    for (const [tty, members] of byTty) {
        const shells = members.filter(x => UNIX_SHELLS.includes(programName(x.comm)))
        // The outermost shell is the one the terminal started; nested ones were typed into it
        if (!shells.length) {
            continue
        }
        const shell = shells.find(x => !shells.some(other => other.pid === x.ppid)) ?? shells[0]
        const chain = ancestors(shell, byPid)
        if (isOwn(shell, chain)) {
            continue
        }
        const foreground = members
            .filter(x => x.stat.includes('+') && x.pid !== shell.pid && !WRAPPERS.includes(programName(x.comm)))
            .sort((a, b) => b.pid - a.pid)
        sessions.push({
            pid: shell.pid,
            tty,
            shell: programName(shell.comm),
            hostApp: hostAppOf(chain),
            foreground: foreground.length ? programName(foreground[0].comm) : undefined,
        })
    }
    return sessions.sort((a, b) => a.tty.localeCompare(b.tty, undefined, { numeric: true }))
}

/** Parses `lsof -a -d cwd -Fn -p <pids>` into pid → working directory */
export function parseLsofCwd (output: string): Map<number, string> {
    const result = new Map<number, string>()
    let pid: number|null = null
    for (const line of output.split('\n')) {
        if (line.startsWith('p')) {
            pid = parseInt(line.slice(1))
        } else if (line.startsWith('n') && pid !== null) {
            result.set(pid, line.slice(1))
        }
    }
    return result
}

/** One line for the picker: `zsh — ~/work/api` */
export function sessionTitle (session: ExternalSession, cwd: string|undefined, home?: string): string {
    let where = cwd ?? ''
    if (home && (where === home || where.startsWith(home + '/'))) {
        where = '~' + where.slice(home.length)
    }
    return where ? `${session.shell} — ${where}` : session.shell
}

/** Second line for the picker: `iTerm2 · ttys004 · running vim` */
export function sessionDescription (session: ExternalSession, runningLabel = 'running'): string {
    const parts = [session.hostApp, session.tty]
    if (session.foreground) {
        parts.push(`${runningLabel} ${session.foreground}`)
    }
    return parts.filter(x => !!x).join(' · ')
}
