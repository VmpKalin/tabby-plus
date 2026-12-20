import { Injectable } from '@angular/core'
import { Observable, Subject } from 'rxjs'
import { AppService, ConfigService, PlatformService, SelectorOption, SelectorService, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { SettingsTabComponent } from 'tabby-settings'

import {
    Environment, EnvironmentRule, ProfileFacts, matchEnvironment, resolveEnvironment, sanitizeEnvironments, sanitizeRules,
} from '../model/environments'
import { Shown, visibleText } from '../model/guard'
import { GuardQuestion } from '../model/inputGuard'
import { PatternSet, sanitizePatternList } from '../model/patterns'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type TerminalTab = BaseTerminalTabComponent<any>

/** Groups are followed upwards this far */
const MAX_GROUP_DEPTH = 30

interface Batch {
    environment: Environment
    question: GuardQuestion
    targets: string[]
    resolvers: ((confirmed: boolean) => void)[]
}

/** @hidden */
@Injectable({ providedIn: 'root' })
export class EnvironmentsService {
    /** Fires when a terminal's environment may have changed */
    get changed$ (): Observable<void> { return this.changed }

    private changed = new Subject<void>()
    /** Choices made by hand: an environment id, or null for "none". Kept for as long as the tab lives. */
    private manual = new WeakMap<TerminalTab, string|null>()
    private compiled: { key: string, set: PatternSet }|null = null
    private batches = new Map<string, Batch>()
    private dialogs: Promise<void> = Promise.resolve()

    constructor (
        private app: AppService,
        private config: ConfigService,
        private platform: PlatformService,
        private selector: SelectorService,
        private translate: TranslateService,
    ) {
        config.changed$.subscribe(() => this.changed.next())
    }

    /** The config file is hand-editable, so what comes out of it is cleaned up on every read */
    get environments (): Environment[] {
        return sanitizeEnvironments(this.config.store.environments.items)
    }

    get rules (): EnvironmentRule[] {
        return sanitizeRules(this.config.store.environments.rules, this.environments)
    }

    get patternSources (): string[] {
        return sanitizePatternList(this.config.store.environments.dangerousPatterns)
    }

    /** Compiled once per version of the list */
    get patterns (): PatternSet {
        const sources = this.patternSources
        const key = sources.join('\n')
        if (this.compiled?.key !== key) {
            this.compiled = { key, set: new PatternSet(sources) }
        }
        return this.compiled.set
    }

    async saveEnvironments (items: Environment[], rules: EnvironmentRule[]): Promise<void> {
        this.config.store.environments.items = items
        this.config.store.environments.rules = rules
        await this.config.save()
    }

    async savePatterns (sources: string[]): Promise<void> {
        this.config.store.environments.dangerousPatterns = sources
        await this.config.save()
    }

    factsFor (terminal: TerminalTab): ProfileFacts {
        // A tab restored from an older session may come without parts of its profile
        const profile = terminal.profile as Partial<TerminalTab['profile']>|undefined
        const host = profile?.options?.host
        return {
            id: profile?.id,
            name: profile?.name,
            host: typeof host === 'string' ? host : undefined,
            groups: this.groupNames(profile?.group),
        }
    }

    environmentFor (terminal: TerminalTab): Environment|null {
        return resolveEnvironment(this.manual.get(terminal), this.rules, this.environments, this.factsFor(terminal))
    }

    /** `undefined` hands the terminal back to the rules */
    setManual (terminals: TerminalTab[], choice: string|null|undefined): void {
        for (const terminal of terminals) {
            if (choice === undefined) {
                this.manual.delete(terminal)
            } else {
                this.manual.set(terminal, choice)
            }
        }
        this.changed.next()
    }

    /** What the confirmation calls the terminal: the host of a connection, else the profile or the title */
    targetLabel (terminal: TerminalTab): string {
        const facts = this.factsFor(terminal)
        return visibleText(facts.host ?? facts.name ?? terminal.title).replace(/\s+/g, ' ').slice(0, 80)
    }

    async pickEnvironment (terminals: TerminalTab[]): Promise<void> {
        if (!terminals.length || this.selector.active) {
            return
        }
        const first = terminals[0]
        const current = this.environmentFor(first)
        const byRules = matchEnvironment(this.rules, this.environments, this.factsFor(first))
        const isManual = this.manual.has(first)
        const mark = (active: boolean): string => active ? ' ✓' : ''

        // `result` cannot carry "automatic" as undefined: the selector resolves with it
        const options: SelectorOption<{ choice: string|null|undefined }>[] = [
            {
                name: this.translate.instant('Automatic (by the rules)') + mark(!isManual),
                description: byRules
                    ? this.translate.instant('The rules say: {name}', byRules)
                    : this.translate.instant('No rule matches this terminal'),
                icon: 'fas fa-magic',
                result: { choice: undefined },
            },
            {
                name: this.translate.instant('No environment') + mark(isManual && !current),
                icon: 'fas fa-ban',
                result: { choice: null },
            },
            ...this.environments.map(environment => ({
                name: environment.name + mark(isManual && current?.id === environment.id),
                description: this.confirmDescription(environment),
                icon: 'fas fa-square',
                color: environment.color,
                result: { choice: environment.id },
            })),
            {
                name: this.translate.instant('Edit environments and rules…'),
                icon: 'fas fa-cog',
                callback: () => this.openSettings(),
            },
        ]
        const picked = await this.selector.show(this.translate.instant('Environment of this terminal'), options).catch(() => null)
        if (picked) {
            this.setManual(terminals, picked.choice)
        }
    }

    confirmDescription (environment: Environment): string {
        switch (environment.confirm) {
            case 'always':
                return this.translate.instant('Asks before every command')
            case 'dangerous':
                return this.translate.instant('Asks before dangerous commands')
            default:
                return this.translate.instant('Marks the terminal, never asks')
        }
    }

    openSettings (): void {
        const existing = this.app.tabs.find(tab => tab instanceof SettingsTabComponent) as SettingsTabComponent|undefined
        if (existing) {
            existing.activeTab = 'environments'
            this.app.selectTab(existing)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'environments' } })
        }
    }

    /**
     * Asks the user about a held command or paste. Questions that are the same and arrive
     * together - input broadcast to several panes - share one dialog; dialogs come one at a time.
     * Resolves to false when in doubt.
     */
    confirm (environment: Environment, target: string, question: GuardQuestion): Promise<boolean> {
        const key = JSON.stringify([environment.id, question])
        let batch = this.batches.get(key)
        if (!batch) {
            const created: Batch = { environment, question, targets: [], resolvers: [] }
            batch = created
            this.batches.set(key, created)
            setTimeout(() => {
                this.batches.delete(key)
                this.dialogs = this.dialogs.then(async () => {
                    const confirmed = await this.showDialog(created).catch(() => false)
                    created.resolvers.forEach(resolve => resolve(confirmed))
                })
            })
        }
        batch.targets.push(target)
        return new Promise(resolve => batch!.resolvers.push(resolve))
    }

    private async showDialog (batch: Batch): Promise<boolean> {
        const { question, environment } = batch
        const targets = [...new Set(batch.targets)]
        const where = `${environment.name.toUpperCase()} (${
            targets.length > 3 ? this.translate.instant('{count} terminals', { count: batch.targets.length }) : targets.join(', ')
        })`

        const { message, detail, action } = question.kind === 'paste' ? {
            message: this.translate.instant('Paste {lines} lines into {where}?', { lines: question.lines, where }),
            detail: visibleText(question.text),
            action: this.translate.instant('Paste'),
        } : {
            message: this.translate.instant('Run on {where}?', { where }),
            detail: this.commandDetail(question.shown, question.pattern),
            action: this.translate.instant('Run'),
        }

        const result = await this.platform.showMessageBox({
            type: 'warning',
            message,
            detail,
            buttons: [action, this.translate.instant('Cancel')],
            // Enter was just pressed and may still be held down: it must not confirm
            defaultId: 1,
            cancelId: 1,
        })
        return result.response === 0
    }

    private commandDetail (shown: Shown, pattern?: string): string {
        let detail = ''
        if (shown.kind === 'typed') {
            detail = visibleText(shown.text)
        } else if (shown.kind === 'screen') {
            detail = visibleText(shown.text) + '\n\n' + this.translate.instant('This is the line as the terminal shows it, prompt included: it was edited with keys that cannot be followed (history, completion, cursor).')
        } else if (shown.reason === 'not-echoed') {
            detail = this.translate.instant('The command is not shown: the terminal did not display what was typed.')
        } else {
            detail = this.translate.instant('The command cannot be shown: the line was edited with keys that cannot be followed (history, completion, cursor).')
        }
        if (pattern) {
            detail += '\n\n' + this.translate.instant('Matches the dangerous pattern: {pattern}', { pattern: pattern.slice(0, 160) })
        }
        return detail
    }

    private groupNames (groupId: unknown): string[] {
        const names: string[] = []
        const groups: any[] = Array.isArray(this.config.store.groups) ? this.config.store.groups : []
        let current = typeof groupId === 'string' ? groupId : ''
        for (let depth = 0; current && depth < MAX_GROUP_DEPTH; depth++) {
            const id = current
            const group = groups.find(x => x?.id === id)
            // A profile from elsewhere (an imported host file) may name its group directly
            names.push(typeof group?.name === 'string' ? group.name : id)
            current = typeof group?.parentGroupId === 'string' ? group.parentGroupId : ''
        }
        return names
    }
}
