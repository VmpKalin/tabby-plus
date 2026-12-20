import { Injectable, Injector } from '@angular/core'
import { Command, CommandContext, CommandLocation, CommandProvider, CommandService, PlatformService, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { SessionLogService } from './services/sessionLog.service'

/** Upstream's "Export to file": the current buffer as plain text through a save dialog */
const EXPORT_COMMAND = 'electron:export-terminal-to-file'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SessionLogCommandProvider extends CommandProvider {
    constructor (
        private sessionLog: SessionLogService,
        private platform: PlatformService,
        private translate: TranslateService,
        private injector: Injector,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const reveal: Command = {
            id: 'session-log:reveal-folder',
            group: 'session-log',
            label: this.translate.instant('Open the session log folder'),
            weight: 31,
            locations: [],
            hotkey: 'session-log-reveal-folder',
            run: async () => this.sessionLog.revealDirectory(),
        }
        const tab = context.tab
        if (!(tab instanceof BaseTerminalTabComponent)) {
            return [reveal]
        }

        const menus = [CommandLocation.TabBodyMenu, CommandLocation.TabHeaderMenu]
        const recording = this.sessionLog.isRecording(tab)
        const commands: Command[] = [
            {
                // The hotkey and the command palette; the menus have the explicit items below
                id: 'session-log:toggle',
                group: 'session-log',
                label: recording
                    ? this.translate.instant('Session log: stop recording')
                    : this.translate.instant('Session log: record output to a file'),
                weight: 30,
                locations: [],
                hotkey: 'session-log-toggle',
                run: async () => this.sessionLog.toggle(tab),
            },
            {
                // Upstream has the command but no hotkey for it
                id: 'session-log:save-scrollback',
                group: 'session-log',
                label: this.translate.instant('Session log: save scrollback to a file'),
                weight: 30,
                locations: [],
                hotkey: 'session-log-save-scrollback',
                // Looked up late: CommandService itself is built from the command providers
                run: async () => this.injector.get(CommandService).run(EXPORT_COMMAND, { tab }),
            },
            reveal,
        ]
        if (recording) {
            commands.push({
                id: 'session-log:stop',
                group: 'session-log',
                label: this.translate.instant('Stop recording output'),
                fullLabel: this.translate.instant('Session log: stop recording output'),
                weight: 30,
                locations: menus,
                checked: true,
                run: async () => this.sessionLog.stop(tab),
            }, {
                id: 'session-log:open-current',
                group: 'session-log',
                label: this.translate.instant('Open the current session log'),
                fullLabel: this.translate.instant('Session log: open the current session log'),
                weight: 30.1,
                locations: menus,
                hotkey: 'session-log-open-current',
                run: async () => this.openCurrent(tab),
            })
        } else {
            commands.push({
                id: 'session-log:record-text',
                group: 'session-log',
                label: this.translate.instant('Record output to a text file'),
                fullLabel: this.translate.instant('Session log: record output to a text file'),
                weight: 30,
                locations: menus,
                hotkey: 'session-log-record-text',
                run: async () => { await this.sessionLog.start(tab, { format: 'text' }) },
            }, {
                id: 'session-log:record-cast',
                group: 'session-log',
                label: this.translate.instant('Record output as asciicast (no redaction)'),
                fullLabel: this.translate.instant('Session log: record output as asciicast (no redaction)'),
                weight: 30.1,
                locations: menus,
                hotkey: 'session-log-record-cast',
                run: async () => { await this.sessionLog.start(tab, { format: 'cast' }) },
            })
        }
        return commands
    }

    private async openCurrent (tab: BaseTerminalTabComponent<any>): Promise<void> {
        const file = await this.sessionLog.flush(tab)
        if (!file) {
            return
        }
        if (file.endsWith('.log')) {
            this.platform.openPath(file)
        } else {
            // Nothing opens a .cast file by default
            this.platform.showItemInFolder(file)
        }
    }
}
