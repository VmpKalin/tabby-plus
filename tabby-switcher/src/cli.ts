import { Injectable } from '@angular/core'
import { CLIHandler, CLIEvent, HostWindowService, NotificationsService, ProfilesService, QuickConnectProfileProvider, TranslateService } from 'tabby-core'
import { resolveSSHTarget } from './sshTarget'
import { RecentsService } from './services/recents.service'

/** `tabby-plus ssh <alias | [user@]host[:port]>` */
@Injectable()
export class SSHTargetCLIHandler extends CLIHandler {
    firstMatchOnly = true
    priority = 0

    constructor (
        private profiles: ProfilesService,
        private hostWindow: HostWindowService,
        private notifications: NotificationsService,
        private recents: RecentsService,
        private translate: TranslateService,
    ) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        if (event.argv._[0] !== 'ssh') {
            return false
        }
        // `target` is declared in app/lib/cli.ts; the CLIEvent typing in tabby-core lists
        // upstream's arguments only
        const target = String((event.argv as any).target ?? event.argv._[1] ?? '').trim()
        this.hostWindow.bringToFront()
        await this.open(target)
        return true
    }

    private async open (target: string): Promise<void> {
        const resolution = resolveSSHTarget(target, await this.profiles.getProfiles())

        if (resolution.kind === 'profile') {
            if (resolution.profile.id) {
                this.recents.recordHost(resolution.profile.id)
            }
            await this.profiles.openNewTabForProfile(resolution.profile)
            return
        }

        if (resolution.kind === 'quick-connect') {
            const provider = this.profiles.getProviders().find(x => x.id === 'ssh')
            const profile = provider instanceof QuickConnectProfileProvider ? provider.quickConnect(resolution.query) : null
            if (profile) {
                await this.profiles.openNewTabForProfile(profile)
                return
            }
        }

        this.notifications.error(
            this.translate.instant('No SSH profile or ~/.ssh/config host named "{target}"', { target }),
            this.translate.instant('Use a profile name, a host alias, or user@host[:port]'),
        )
    }
}
