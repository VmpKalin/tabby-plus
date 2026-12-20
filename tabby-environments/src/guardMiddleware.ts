import { SessionMiddleware } from 'tabby-terminal'

import { GuardHost, InputGuard } from './model/inputGuard'

/**
 * Sits at the terminal end of a session's middleware stack, so it sees what the user
 * types, pastes or has sent for them before anything else does - and nothing that Tabby
 * sends on its own further down (login scripts, file transfers).
 * @hidden
 */
export class GuardMiddleware extends SessionMiddleware {
    private guard: InputGuard

    constructor (host: Omit<GuardHost, 'forward'>) {
        super()
        this.guard = new InputGuard({ ...host, forward: data => this.outputToSession.next(data) })
    }

    feedFromTerminal (data: Buffer): void {
        this.guard.feed(data)
    }

    close (): void {
        this.guard.close()
        super.close()
    }
}
