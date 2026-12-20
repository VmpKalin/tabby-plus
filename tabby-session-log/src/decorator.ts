import { Injectable } from '@angular/core'
import { BaseTerminalTabComponent, TerminalDecorator } from 'tabby-terminal'

import { SessionLogService } from './services/sessionLog.service'

/**
 * Starts recording for tabs that match an auto-record rule. A tab restored after a restart
 * comes through here like any new tab: it is recorded again only if a rule says so, never
 * because it was being recorded before.
 * @hidden
 */
@Injectable()
export class SessionLogDecorator extends TerminalDecorator {
    constructor (private sessionLog: SessionLogService) { super() }

    attach (terminal: BaseTerminalTabComponent<any>): void {
        if (this.sessionLog.matchesAutoRecord(terminal)) {
            void this.sessionLog.start(terminal, { auto: true })
        }
    }

    detach (terminal: BaseTerminalTabComponent<any>): void {
        void this.sessionLog.stop(terminal, { silent: true })
        super.detach(terminal)
    }
}
