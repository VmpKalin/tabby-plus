import { Injectable } from '@angular/core'
import { NewTabParameters, RecoveryToken, TabRecoveryProvider } from 'tabby-core'
import { TMUX_SESSIONS_TAB_TOKEN, TmuxSessionsTabComponent } from './components/tmuxSessionsTab.component'

/** @hidden */
@Injectable()
export class TmuxRecoveryProvider extends TabRecoveryProvider<TmuxSessionsTabComponent> {
    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === TMUX_SESSIONS_TAB_TOKEN
    }

    async recover (): Promise<NewTabParameters<TmuxSessionsTabComponent>> {
        return { type: TmuxSessionsTabComponent }
    }
}
