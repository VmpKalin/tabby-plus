import { Injectable } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { BaseTerminalTabComponent, TerminalDecorator } from 'tabby-terminal'

import { Environment, contrastColor } from './model/environments'
import { EnvironmentsService } from './services/environments.service'
import { EnvironmentsTerminalsService } from './services/terminals.service'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type TerminalTab = BaseTerminalTabComponent<any>

interface Badge {
    badge: HTMLElement|null
    stripe: HTMLElement|null
}

/**
 * Draws the badge in a terminal once it is on screen. The colour and the guard do not wait
 * for that: see EnvironmentsTerminalsService.
 * @hidden
 */
@Injectable({ providedIn: 'root' })
export class EnvironmentsDecorator extends TerminalDecorator {
    private badges = new Map<TerminalTab, Badge>()

    constructor (
        private config: ConfigService,
        private terminals: EnvironmentsTerminalsService,
        environments: EnvironmentsService,
    ) {
        super()
        terminals.start()
        environments.changed$.subscribe(() => {
            for (const [terminal, badge] of this.badges) {
                this.applyBadge(terminal, badge)
            }
        })
    }

    attach (terminal: TerminalTab): void {
        const badge: Badge = { badge: null, stripe: null }
        this.badges.set(terminal, badge)
        this.applyBadge(terminal, badge)
    }

    detach (terminal: TerminalTab): void {
        const badge = this.badges.get(terminal)
        badge?.badge?.remove()
        badge?.stripe?.remove()
        this.badges.delete(terminal)
        super.detach(terminal)
    }

    private applyBadge (terminal: TerminalTab, state: Badge): void {
        // Also covers a terminal that is not in a tab the app knows about
        const environment: Environment|null = this.terminals.track(terminal).environment
        const host: HTMLElement|undefined = terminal.content?.nativeElement
        const settings = this.config.store.environments
        if (!environment || !settings.showBadge || !host) {
            state.badge?.remove()
            state.stripe?.remove()
            state.badge = null
            state.stripe = null
            return
        }
        if (!state.badge || !state.stripe) {
            state.stripe = document.createElement('span')
            state.badge = document.createElement('span')
            state.badge.className = 'environment-badge'
            state.stripe.className = 'environment-stripe'
            for (const element of [state.stripe, state.badge]) {
                // Above xterm's layers, and never in the way of the mouse
                Object.assign(element.style, { position: 'absolute', zIndex: '20', pointerEvents: 'none', userSelect: 'none' })
                element.setAttribute('aria-hidden', 'true')
            }
            Object.assign(state.stripe.style, { left: '0', right: '0', height: '2px' })
            Object.assign(state.badge.style, {
                right: '18px',
                padding: '1px 7px',
                borderRadius: '3px',
                font: '700 10px/14px system-ui, sans-serif',
                letterSpacing: '0.06em',
                whiteSpace: 'nowrap',
                opacity: '0.9',
            })
        }
        const bottom = settings.badgePosition === 'bottom-right'
        Object.assign(state.stripe.style, { top: bottom ? '' : '0', bottom: bottom ? '0' : '', background: environment.color })
        Object.assign(state.badge.style, {
            top: bottom ? '' : '5px',
            bottom: bottom ? '5px' : '',
            background: environment.color,
            color: contrastColor(environment.color),
        })
        state.badge.textContent = environment.label
        if (state.stripe.parentElement !== host) {
            host.appendChild(state.stripe)
        }
        if (state.badge.parentElement !== host) {
            host.appendChild(state.badge)
        }
    }
}
