import * as crypto from 'crypto'
import { Component, HostBinding } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { X11Socket } from '../session/x11'
import { ConfigService, HostAppService, NotificationsService, PartialProfile, Platform, PlatformService, ProfilesService, TranslateService } from 'tabby-core'
import { KnownHostListItem, SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { SSHProfile } from '../api'
import { CopyableProfile, isLinkedProfile, planImportedCopies } from '../importCopy'

// Same name as the built-in group of the linked profiles, so copies are easy to find
const IMPORT_GROUP_NAME = 'Imported from .ssh/config'
// Rendering thousands of rows would freeze the page; the filter narrows the list instead
const KNOWN_HOSTS_PAGE = 100

/** @hidden */
@Component({
    templateUrl: './sshSettingsTab.component.pug',
})
export class SSHSettingsTabComponent {
    Platform = Platform
    defaultX11Display: string

    knownHosts: KnownHostListItem[] = []
    visibleKnownHosts: KnownHostListItem[] = []
    hiddenKnownHosts = 0
    knownHostsFilter = ''
    knownHostsError = ''

    importedProfiles: PartialProfile<SSHProfile>[] = []
    /** ids of linked profiles that already have an editable copy */
    copiedIds = new Set<string>()

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        public hostApp: HostAppService,
        public knownHostsService: SSHKnownHostsService,
        private profilesService: ProfilesService,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        const spec = X11Socket.resolveDisplaySpec()
        if ('path' in spec) {
            this.defaultX11Display = spec.path
        } else {
            this.defaultX11Display = `${spec.host}:${spec.port}`
        }
    }

    async ngOnInit (): Promise<void> {
        await Promise.all([this.refreshKnownHosts(), this.refreshImported()])
    }

    async refreshKnownHosts (): Promise<void> {
        try {
            this.knownHosts = await this.knownHostsService.list()
            this.knownHostsError = ''
        } catch (error) {
            this.knownHosts = []
            this.knownHostsError = error.message
        }
        this.filterKnownHosts()
    }

    filterKnownHosts (): void {
        const query = this.knownHostsFilter.trim().toLowerCase()
        const matching = !query ? this.knownHosts : this.knownHosts.filter(item =>
            item.hosts.toLowerCase().includes(query)
            || item.keyType.toLowerCase().includes(query)
            || item.fingerprint.toLowerCase().includes(query)
            || item.comment.toLowerCase().includes(query)
            // lets a hashed entry be found by typing the exact host name
            || item.hashed && item.matchesHost(query),
        )
        this.visibleKnownHosts = matching.slice(0, KNOWN_HOSTS_PAGE)
        this.hiddenKnownHosts = matching.length - this.visibleKnownHosts.length
    }

    describeKnownHostSource (item: KnownHostListItem): string {
        return this.knownHostsService.describeSource(item.file, item.lineNumber)
    }

    async forgetKnownHost (item: KnownHostListItem): Promise<void> {
        const host = item.hashed ? this.translate.instant(_('this hashed entry')) : item.hosts
        const detail = item.file === null
            ? this.translate.instant(_('The next connection to this host will ask you to verify its key again.'))
            : this.translate.instant(_('The line is removed from {file}; the previous content is kept as {backup}. The next connection to this host will ask you to verify its key again.'), {
                file: item.file,
                backup: `${item.file}.old`,
            })
        const answer = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Forget the {type} host key of {host}?'), { type: item.keyType, host }),
            detail: `${item.fingerprint}\n\n${detail}`,
            buttons: [
                this.translate.instant(_('Forget')),
                this.translate.instant(_('Cancel')),
            ],
            defaultId: 1,
            cancelId: 1,
        })
        if (answer.response !== 0) {
            return
        }
        try {
            await this.knownHostsService.forget(item)
        } catch (error) {
            this.notifications.error(this.translate.instant(_('Could not remove the host key')), error.message)
        }
        await this.refreshKnownHosts()
    }

    async refreshImported (): Promise<void> {
        const all = await this.profilesService.getProfiles({ clone: true })
        this.importedProfiles = all.filter(x => x.type === 'ssh' && x.isBuiltin && isLinkedProfile(x)) as PartialProfile<SSHProfile>[]
        this.copiedIds = new Set(all.filter(x => !x.isBuiltin).map(x => (x as CopyableProfile).importedFrom?.id).filter((x): x is string => !!x))
    }

    async setConfigImport (): Promise<void> {
        await this.config.save()
        await this.refreshImported()
    }

    describeImported (profile: PartialProfile<SSHProfile>): string {
        const options = profile.options
        return `${options?.user ? options.user + '@' : ''}${options?.host ?? ''}${options?.port ? ':' + options.port : ''}`
    }

    /** Clones linked profiles (and the jump hosts they need) into editable ones, or refreshes existing copies */
    async copyImported (profiles: PartialProfile<SSHProfile>[]): Promise<void> {
        const groups = this.profilesService.getSyncProfileGroups()
        const existingGroup = groups.find(x => x.name === IMPORT_GROUP_NAME)
        const groupId = existingGroup?.id ?? crypto.randomUUID()

        const existing = await this.profilesService.getProfiles({ includeBuiltin: false, clone: true })
        const plan = planImportedCopies(
            this.importedProfiles as CopyableProfile[],
            existing as CopyableProfile[],
            profiles.map(x => x.id!),
            groupId,
            name => `ssh:custom:${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}:${crypto.randomUUID()}`,
        )
        try {
            if (plan.create.length && !existingGroup) {
                await this.profilesService.newProfileGroup({ id: groupId, name: IMPORT_GROUP_NAME }, { genId: false })
            }
            for (const profile of plan.create) {
                await this.profilesService.newProfile(profile as PartialProfile<SSHProfile>, { genId: false })
            }
            for (const profile of plan.update) {
                await this.profilesService.writeProfile(profile as PartialProfile<SSHProfile>)
            }
            if (plan.create.length || plan.update.length) {
                await this.config.save()
            }
        } catch (error) {
            this.notifications.error(this.translate.instant(_('Could not copy the profiles')), error.message)
            return
        }
        this.notifications.info(this.translate.instant(_('{created} created, {updated} updated, {unchanged} already up to date'), {
            created: plan.create.length,
            updated: plan.update.length,
            unchanged: plan.unchanged,
        }))
        await this.refreshImported()
    }
}
