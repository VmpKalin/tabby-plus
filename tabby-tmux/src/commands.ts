import { Injectable } from '@angular/core'
import { AppService, Command, CommandLocation, CommandProvider, SplitTabComponent, TranslateService } from 'tabby-core'
import { TmuxSessionsTabComponent } from './components/tmuxSessionsTab.component'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TmuxCommandProvider extends CommandProvider {
    constructor (
        private app: AppService,
        private translate: TranslateService,
    ) {
        super()
    }

    async provide (): Promise<Command[]> {
        return [{
            id: 'tmux:sessions',
            icon: require('./icons/tmux.svg'),
            label: this.translate.instant('tmux sessions'),
            weight: 20,
            locations: [CommandLocation.RightToolbar, CommandLocation.StartPage],
            hotkey: 'tmux-sessions',
            run: async () => this.openPanel(),
        }]
    }

    /** One panel is enough: focus it if it exists, wherever the user has docked it */
    openPanel (): void {
        for (const tab of this.app.tabs) {
            if (tab instanceof TmuxSessionsTabComponent) {
                this.app.selectTab(tab)
                return
            }
            if (tab instanceof SplitTabComponent) {
                const pane = tab.getAllTabs().find(x => x instanceof TmuxSessionsTabComponent)
                if (pane) {
                    this.app.selectTab(tab)
                    tab.focus(pane)
                    return
                }
            }
        }
        this.app.openNewTab({ type: TmuxSessionsTabComponent })
    }
}
