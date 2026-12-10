import * as os from 'os'
import { Injectable } from '@angular/core'
import { Observable, Subject, debounceTime } from 'rxjs'
import { ConfigService } from 'tabby-core'
import { RecentFolder, sanitizeRecentFolders, touchRecentFolder, folderKey } from '../recentFolders'
import { TabTrackerService } from './tabTracker.service'

/** Recents are bookkeeping, not settings: no need to rewrite the config file on every `cd` */
const SAVE_DELAY = 10000
const MAX_RECENT_HOSTS = 200

/**
 * Remembers which local folders and which profiles were used last, in the config under
 * `switcher`.
 */
@Injectable({ providedIn: 'root' })
export class RecentsService {
    private changed = new Subject<void>()
    private dirty = new Subject<void>()
    private windows = process.platform === 'win32'

    get changed$ (): Observable<void> { return this.changed }

    private constructor (
        private config: ConfigService,
        tracker: TabTrackerService,
    ) {
        this.dirty.pipe(debounceTime(SAVE_DELAY)).subscribe(() => {
            this.config.save()
        })

        tracker.cwdObserved$.subscribe(tracked => {
            if (tracked.tab.profile.type === 'local' && tracked.cwd) {
                this.recordFolder(tracked.cwd, tracked.tab.profile.id || undefined)
            }
        })

        // Whichever way a profile was opened, closing its tab is the moment it stops being
        // "open" and starts being "recent"
        tracker.tabClosed$.subscribe(tracked => {
            if (tracked.tab.profile.id) {
                this.recordHost(tracked.tab.profile.id, tracked.lastActivity)
            }
        })
    }

    get folders (): RecentFolder[] {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        return sanitizeRecentFolders(this.config.store?.switcher?.recentFolders)
    }

    recordFolder (path: string, profileId?: string): void {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!this.config.store?.switcher) {
            return
        }
        const updated = touchRecentFolder(this.folders, path, Date.now(), {
            limit: this.config.store.switcher.recentFoldersLimit,
            windows: this.windows,
            profileId,
            ignore: [os.homedir()],
        })
        if (updated) {
            this.config.store.switcher.recentFolders = updated
            this.markDirty()
        }
    }

    forgetFolder (path: string): void {
        const key = folderKey(path, this.windows)
        this.config.store.switcher.recentFolders = this.folders.filter(x => folderKey(x.path, this.windows) !== key)
        this.markDirty()
    }

    hostLastUsed (profileId: string|undefined): number|undefined {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        const value = profileId ? this.config.store?.switcher?.recentHosts?.[profileId] : undefined
        return typeof value === 'number' ? value : undefined
    }

    recordHost (profileId: string, time = Date.now()): void {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!this.config.store?.switcher) {
            return
        }
        const entries = Object.entries<unknown>({ ...this.config.store.switcher.recentHosts, [profileId]: time })
            .filter((x): x is [string, number] => typeof x[1] === 'number')
            .sort((a, b) => b[1] - a[1])
            .slice(0, MAX_RECENT_HOSTS)
        this.config.store.switcher.recentHosts = Object.fromEntries(entries)
        this.markDirty()
    }

    private markDirty (): void {
        this.changed.next()
        this.dirty.next()
    }
}
