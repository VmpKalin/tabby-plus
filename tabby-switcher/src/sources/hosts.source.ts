import { Injectable } from '@angular/core'
import { Observable, Subject, merge } from 'rxjs'
import { ConfigService, PartialProfile, Profile, ProfilesService, TranslateService } from 'tabby-core'
import { SwitcherItem, SwitcherSourceProvider } from '../api'
import { profileSearchFields } from '../profileMeta'
import { ProfileMetaService } from '../services/profileMeta.service'
import { RecentsService } from '../services/recents.service'
import { TabTrackerService, TrackedTab } from '../services/tabTracker.service'

interface CachedProfile {
    profile: PartialProfile<Profile>
    groupPath: string[]
    description: string|null
}

/** Saved profiles of every type: the user's own, built-in and imported ones */
@Injectable({ providedIn: 'root' })
export class HostsSwitcherSource extends SwitcherSourceProvider {
    changed$: Observable<void>
    private cache: CachedProfile[] = []
    private reloaded = new Subject<void>()
    private reloading = false

    private constructor (
        private config: ConfigService,
        private profiles: ProfilesService,
        private meta: ProfileMetaService,
        private recents: RecentsService,
        private tracker: TabTrackerService,
        private translate: TranslateService,
    ) {
        super()
        this.changed$ = merge(this.reloaded, this.meta.changed$, this.recents.changed$)
        this.config.ready$.subscribe(() => this.refresh())
        this.config.changed$.subscribe(() => this.refresh())
    }

    /**
     * `ProfilesService.getProfiles()` is asynchronous (providers build their built-in
     * profiles, the importer reads ~/.ssh/config), so the list is kept here.
     */
    refresh (): void {
        if (this.reloading) {
            return
        }
        this.reloading = true
        this.reload().catch(error => {
            console.warn('Switcher: could not load profiles', error)
        }).finally(() => {
            this.reloading = false
        })
    }

    getItems (): SwitcherItem[] {
        const openLabel = this.translate.instant('open')
        return this.cache.map(({ profile, groupPath, description }): SwitcherItem => {
            const meta = this.meta.get(profile.id)
            const fields = profileSearchFields(profile, meta, groupPath, description)
            const isOpen = !!this.findOpenTab(profile.id)
            return {
                id: `host:${profile.id}`,
                type: 'host',
                typeLabel: profile.type,
                title: profile.name,
                host: fields.host,
                detail: [isOpen ? openLabel : '', fields.detail].filter(x => x).join(' · ') || undefined,
                keywords: fields.keywords,
                icon: profile.icon ?? undefined,
                color: profile.color ?? undefined,
                // Not `isOpen`: its tab is listed by the tabs source, and counting the
                // profile as open too would show everything that is running twice
                lastActivity: this.recents.hostLastUsed(profile.id),
                favorite: meta.favorite,
                profileId: profile.id,
                activate: () => this.activate(profile),
                activateNew: () => this.launch(profile),
            }
        })
    }

    /** The profile as `ProfilesService.getProfiles()` last returned it */
    findProfile (profileId: string|undefined): PartialProfile<Profile>|null {
        return profileId ? this.cache.find(x => x.profile.id === profileId)?.profile ?? null : null
    }

    private async reload (): Promise<void> {
        const blacklist: string[] = this.config.store.profileBlacklist ?? []
        const profiles = (await this.profiles.getProfiles())
            .filter(x => x.id && !x.isTemplate && !blacklist.includes(x.id))
        this.cache = profiles.map(profile => {
            let description: string|null = null
            try {
                description = this.profiles.getDescription(profile)
            } catch {
                // A profile of a provider that is no longer installed
            }
            return {
                profile,
                groupPath: this.profiles.resolveProfileGroupPath(profile.group ?? ''),
                description,
            }
        })
        this.reloaded.next()
    }

    private findOpenTab (profileId: string|undefined): TrackedTab|null {
        let found: TrackedTab|null = null
        if (profileId) {
            for (const tracked of this.tracker.all()) {
                if (tracked.tab.profile.id === profileId && (!found || tracked.lastActivity > found.lastActivity)) {
                    found = tracked
                }
            }
        }
        return found
    }

    private async activate (profile: PartialProfile<Profile>): Promise<void> {
        const open = this.findOpenTab(profile.id)
        if (open) {
            this.tracker.focus(open.tab)
        } else {
            await this.launch(profile)
        }
    }

    private async launch (profile: PartialProfile<Profile>): Promise<void> {
        if (profile.id) {
            this.recents.recordHost(profile.id)
        }
        await this.profiles.launchProfile(profile)
    }
}
