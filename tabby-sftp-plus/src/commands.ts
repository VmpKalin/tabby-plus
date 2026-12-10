import { Injectable } from '@angular/core'
import { AppService, BaseTabComponent, Command, CommandContext, CommandLocation, CommandProvider, NotificationsService, SplitTabComponent, TabsService, TranslateService } from 'tabby-core'
import { SSHTabComponent } from 'tabby-ssh'
import { SftpPlusTabComponent } from './components/sftpPlusTab.component'

// The toolbar wants raw SVG (see CommandLocation.RightToolbar); inlined at build time
const ICON: string = require('@fortawesome/fontawesome-free/svgs/solid/folder-tree.svg')

/** The SSH tab a command context is about: the tab itself or the focused pane of a split */
function sshTabOf (tab: BaseTabComponent|null|undefined): SSHTabComponent|null {
    if (tab instanceof SSHTabComponent) {
        return tab
    }
    if (tab instanceof SplitTabComponent) {
        const focused = tab.getFocusedTab()
        return focused instanceof SSHTabComponent ? focused : null
    }
    return null
}

/**
 * "SFTP browser": in the SSH tab's menus, as a toolbar button and on the `sftp-plus` hotkey.
 * @hidden
 */
@Injectable({ providedIn: 'root' })
export class SftpPlusCommandProvider extends CommandProvider {
    constructor (
        private app: AppService,
        private tabs: TabsService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const sshTab = sshTabOf(context.tab)
        const command: Command = {
            id: 'sftp-plus:open',
            label: this.translate.instant('SFTP browser (two panes)'),
            icon: ICON,
            hotkey: 'sftp-plus',
            // The toolbar is built once at startup, so the button cannot depend on the tab
            // that is active then: it always exists and looks at the active tab when clicked
            locations: [CommandLocation.RightToolbar],
            weight: 6,
            run: async () => this.open(sshTabOf(this.app.activeTab)),
        }
        if (sshTab) {
            command.group = 'ssh:sftp'
            command.weight = 10.6
            command.locations = [CommandLocation.TabHeaderMenu, CommandLocation.TabBodyMenu, CommandLocation.RightToolbar]
            command.run = async () => this.open(sshTab)
        }
        return [command]
    }

    /** Opens the browser for an SSH tab right next to it, or shows the one already open */
    open (sshTab: SSHTabComponent|null): void {
        if (!sshTab) {
            this.notifications.notice(this.translate.instant('Open an SSH tab first: the SFTP browser uses its connection'))
            return
        }
        if (!sshTab.sshSession?.open) {
            this.notifications.error(this.translate.instant('The SSH session is not connected'))
            return
        }
        const existing = this.app.tabs.find(tab => tab instanceof SftpPlusTabComponent && tab.belongsTo(sshTab))
        if (existing) {
            this.app.selectTab(existing)
            return
        }
        const tab = this.tabs.create({ type: SftpPlusTabComponent, inputs: { sshTab } })
        const index = this.app.tabs.indexOf(sshTab.topmostParent ?? sshTab)
        this.app.addTabRaw(tab, index >= 0 ? index + 1 : null)
    }
}
