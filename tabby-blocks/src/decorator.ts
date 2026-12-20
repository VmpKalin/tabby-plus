import { Injectable } from '@angular/core'
import { BaseTerminalTabComponent, TerminalDecorator } from 'tabby-terminal'

import { BlocksService } from './services/blocks.service'

/** @hidden */
@Injectable()
export class BlocksDecorator extends TerminalDecorator {
    constructor (private blocks: BlocksService) {
        super()
    }

    attach (terminal: BaseTerminalTabComponent<any>): void {
        this.blocks.attach(terminal)
    }

    detach (terminal: BaseTerminalTabComponent<any>): void {
        this.blocks.detach(terminal)
        super.detach(terminal)
    }
}
