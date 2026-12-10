import * as fs from 'fs'
import * as os from 'os'
import { execFile } from 'child_process'
import { Injectable } from '@angular/core'
import { NotificationsService, PartialProfile, ProfilesService, SelectorOption, SelectorService, TranslateService } from 'tabby-core'
import { LocalProfile, TerminalService } from 'tabby-local'

import { ExternalSession, findSessions, parseLsofCwd, parsePs, parseWindowsProcesses, programName, sessionDescription, sessionTitle } from '../model/sessions'

export interface ExternalTerminal extends ExternalSession {
    cwd?: string
}

function run (command: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(command, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
            // lsof exits with 1 when it could not read some of the processes but still prints the rest
            if (error && !stdout) {
                reject(error)
            } else {
                resolve(stdout)
            }
        })
    })
}

/**
 * Terminals that are open in other applications, and "importing" one: a new local tab with the
 * same shell in the same folder. The running process itself stays where it is, because an
 * operating system does not let one terminal take over another's process.
 */
@Injectable({ providedIn: 'root' })
export class ExternalTerminalsService {
    constructor (
        private terminal: TerminalService,
        private profiles: ProfilesService,
        private selector: SelectorService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    async list (): Promise<ExternalTerminal[]> {
        const sessions = await this.findSessions()
        const cwds = await this.workingDirectories(sessions.map(x => x.pid))
        return sessions.map(session => ({ ...session, cwd: cwds.get(session.pid) }))
    }

    async showSelector (): Promise<void> {
        let terminals: ExternalTerminal[] = []
        try {
            terminals = await this.list()
        } catch (error) {
            console.error('Could not list external terminals:', error)
            this.notifications.error(this.translate.instant('Could not read the list of running terminals'))
            return
        }
        if (!terminals.length) {
            this.notifications.info(this.translate.instant('No terminals are open in other applications'))
            return
        }
        const home = os.homedir()
        const options: SelectorOption<void>[] = terminals.map(terminal => ({
            name: sessionTitle(terminal, terminal.cwd, home),
            description: sessionDescription(terminal, this.translate.instant('running')),
            icon: 'fas fa-terminal',
            callback: () => {
                this.import(terminal).catch(error => console.error('Import failed:', error))
            },
        }))
        await this.selector.show(this.translate.instant('Import a terminal from another application'), options).catch(() => null)
    }

    async import (terminal: ExternalTerminal): Promise<void> {
        const cwd = terminal.cwd && await fs.promises.stat(terminal.cwd).then(x => x.isDirectory(), () => false)
            ? terminal.cwd
            : null
        const tab = await this.terminal.openTab(await this.profileFor(terminal.shell), cwd)
        if (!tab) {
            return
        }
        if (!cwd) {
            this.notifications.info(this.translate.instant('The folder of that terminal could not be read; the tab was opened in the default folder'))
        }
        if (terminal.foreground) {
            this.notifications.info(this.translate.instant(
                '{program} is still running in {app}: a running program cannot be moved to another terminal',
                { program: terminal.foreground, app: terminal.hostApp || this.translate.instant('the other terminal') },
            ))
        }
    }

    /** A local profile that starts the same shell, or null for the default profile */
    private async profileFor (shell: string): Promise<PartialProfile<LocalProfile>|null> {
        const all = await this.profiles.getProfiles({ includeBuiltin: true })
        const match = all.find(profile =>
            profile.type === 'local'
            && typeof profile.options?.['command'] === 'string'
            && programName(profile.options['command']).toLowerCase() === shell.toLowerCase(),
        )
        return match as PartialProfile<LocalProfile>|undefined ?? null
    }

    private async findSessions (): Promise<ExternalSession[]> {
        const own = [process.pid, process.ppid]
        if (process.platform === 'win32') {
            const json = await run('powershell.exe', [
                '-NoProfile', '-NonInteractive', '-Command',
                'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress',
            ])
            return findSessions(parseWindowsProcesses(json), own)
        }
        return findSessions(parsePs(await run('ps', ['-axo', 'pid=,ppid=,tty=,stat=,comm='])), own)
    }

    private async workingDirectories (pids: number[]): Promise<Map<number, string>> {
        const result = new Map<number, string>()
        if (!pids.length) {
            return result
        }
        if (process.platform === 'linux') {
            await Promise.all(pids.map(async pid => {
                const cwd = await fs.promises.readlink(`/proc/${pid}/cwd`).catch(() => null)
                if (cwd) {
                    result.set(pid, cwd)
                }
            }))
            return result
        }
        if (process.platform === 'darwin') {
            const output = await run('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')]).catch(() => '')
            return parseLsofCwd(output)
        }
        // Windows: the same native helper that tracks the folder of Tabby's own tabs
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { getWorkingDirectoryFromPID } = require('native-process-working-directory')
            for (const pid of pids) {
                const cwd = getWorkingDirectoryFromPID(pid)
                if (cwd) {
                    result.set(pid, cwd)
                }
            }
        } catch (error) {
            console.warn('Could not read working directories:', error)
        }
        return result
    }
}
