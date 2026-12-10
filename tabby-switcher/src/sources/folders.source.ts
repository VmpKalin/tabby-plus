import * as fs from 'fs'
import { Injectable } from '@angular/core'
import { Observable } from 'rxjs'
import { NotificationsService, TranslateService } from 'tabby-core'
import { TerminalService } from 'tabby-local'
import { SwitcherItem, SwitcherSourceProvider } from '../api'
import { RecentFolder, folderTitle } from '../recentFolders'
import { RecentsService } from '../services/recents.service'
import { HostsSwitcherSource } from './hosts.source'

/** Folders that local terminal tabs were recently in; opens a new local terminal there */
@Injectable({ providedIn: 'root' })
export class FoldersSwitcherSource extends SwitcherSourceProvider {
    changed$: Observable<void>

    private constructor (
        private recents: RecentsService,
        private hosts: HostsSwitcherSource,
        private terminal: TerminalService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        super()
        this.changed$ = this.recents.changed$
    }

    getItems (): SwitcherItem[] {
        return this.recents.folders.map((folder): SwitcherItem => ({
            id: `folder:${folder.path}`,
            type: 'folder',
            title: folderTitle(folder.path),
            cwd: folder.path,
            icon: 'fas fa-folder',
            lastActivity: folder.lastUsed || undefined,
            activate: () => this.open(folder),
        }))
    }

    private async open (folder: RecentFolder): Promise<void> {
        const profile = this.hosts.findProfile(folder.profileId)
        const localProfile = profile?.type === 'local' ? profile : null

        // A guest path (WSL) only exists inside the guest; everything else can be checked
        // here, and a new tab silently opened somewhere else would be worse than an error
        if (!localProfile?.options?.fsBase) {
            const isDirectory = await fs.promises.stat(folder.path).then(x => x.isDirectory(), () => false)
            if (!isDirectory) {
                this.recents.forgetFolder(folder.path)
                this.notifications.error(this.translate.instant('Folder no longer exists: {path}', { path: folder.path }))
                return
            }
        }

        await this.terminal.openTab(localProfile, folder.path)
        this.recents.recordFolder(folder.path, folder.profileId)
    }
}
