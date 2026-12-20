import { Injectable } from '@angular/core'
import { BaseTerminalTabComponent, TerminalDecorator } from 'tabby-terminal'

import { TriggersService } from './services/triggers.service'

/** @hidden */
@Injectable()
export class TriggersDecorator extends TerminalDecorator {
    constructor (private triggers: TriggersService) {
        super()
    }

    attach (terminal: BaseTerminalTabComponent<any>): void {
        this.triggers.attach(terminal)
    }

    detach (terminal: BaseTerminalTabComponent<any>): void {
        this.triggers.detach(terminal)
        super.detach(terminal)
    }
}
