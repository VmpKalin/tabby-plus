import { Injectable } from '@angular/core'
import { Command, CommandContext, CommandLocation, CommandProvider, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { ProfileMetaService } from './services/profileMeta.service'
import { SwitcherService } from './services/switcher.service'
import { HostsSwitcherSource } from './sources/hosts.source'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SwitcherCommandProvider extends CommandProvider {
    private constructor (
        private switcher: SwitcherService,
        private meta: ProfileMetaService,
        private hosts: HostsSwitcherSource,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (context: CommandContext): Promise<Command[]> {
        const commands: Command[] = [{
            id: 'switcher:show',
            label: this.translate.instant('Switcher: jump to a tab, host or folder'),
            locations: [CommandLocation.StartPage],
            icon: require('./icons/switcher.svg'),
            weight: 5,
            hotkey: 'switcher',
            run: async () => this.switcher.toggle(),
        }]

        // Only for tabs of a saved profile: an ad-hoc connection has nothing to attach a note to
        const tab = context.tab
        if (tab instanceof BaseTerminalTabComponent) {
            const profile = this.hosts.findProfile(tab.profile.id)
            if (profile?.id) {
                const profileId = profile.id
                commands.push({
                    id: 'switcher:edit-profile-meta',
                    group: 'switcher:profile-meta',
                    label: this.translate.instant('Tags, note & favourite…'),
                    fullLabel: this.translate.instant('Profile: tags, note & favourite…'),
                    locations: [CommandLocation.TabHeaderMenu],
                    weight: 20,
                    run: async () => {
                        await this.meta.edit(profileId, profile.name)
                    },
                })
            }
        }

        return commands
    }
}
