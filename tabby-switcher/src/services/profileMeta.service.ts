import { Injectable } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { Observable, Subject } from 'rxjs'
import { ConfigService, ProfilesService } from 'tabby-core'
import { ProfileMeta, EMPTY_PROFILE_META, readProfileMeta, applyProfileMeta, compactProfileMeta, isEmptyProfileMeta } from '../profileMeta'
import { ProfileMetaModalComponent } from '../components/profileMetaModal.component'

/**
 * Tags, note and favourite flag of profiles.
 *
 * The user's own profiles carry them as extra keys on the profile object in the config.
 * Built-in and imported profiles are generated on every start and cannot be written to, so
 * theirs are kept under `switcher.profileMeta`, by profile id.
 */
@Injectable({ providedIn: 'root' })
export class ProfileMetaService {
    private changed = new Subject<void>()

    get changed$ (): Observable<void> { return this.changed }

    private constructor (
        private config: ConfigService,
        private profiles: ProfilesService,
        private ngbModal: NgbModal,
    ) { }

    get (profileId: string|undefined): ProfileMeta {
        if (!profileId) {
            return EMPTY_PROFILE_META
        }
        const own = this.ownProfile(profileId)
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        return readProfileMeta(own ?? this.config.store?.switcher?.profileMeta?.[profileId])
    }

    async set (profileId: string, meta: ProfileMeta): Promise<void> {
        const own = this.ownProfile(profileId)
        if (own) {
            await this.profiles.writeProfile(applyProfileMeta(own, meta) as any)
        } else {
            const stored = { ...this.config.store.switcher.profileMeta }
            if (isEmptyProfileMeta(meta)) {
                // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                delete stored[profileId]
            } else {
                stored[profileId] = compactProfileMeta(meta)
            }
            this.config.store.switcher.profileMeta = stored
        }
        await this.config.save()
        this.changed.next()
    }

    async toggleFavorite (profileId: string): Promise<void> {
        const meta = this.get(profileId)
        await this.set(profileId, { ...meta, favorite: !meta.favorite })
    }

    /** Shows the "Tags, note & favourite" dialog; resolves to true if something was saved */
    async edit (profileId: string, profileName: string): Promise<boolean> {
        const modal = this.ngbModal.open(ProfileMetaModalComponent)
        const instance: ProfileMetaModalComponent = modal.componentInstance
        instance.profileName = profileName
        instance.load(this.get(profileId))
        const result: ProfileMeta|null = await modal.result.catch(() => null)
        if (!result) {
            return false
        }
        await this.set(profileId, result)
        return true
    }

    private ownProfile (profileId: string): Record<string, any>|undefined {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        return (this.config.store?.profiles ?? []).find(x => x.id === profileId)
    }
}
