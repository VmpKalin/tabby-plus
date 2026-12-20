import * as os from 'os'
import { Injectable } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { AppService, ConfigService, NotificationsService, PlatformService, SplitTabComponent, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'
import { SettingsTabComponent } from 'tabby-settings'

import { Snippet, SnippetAction, sanitizeGroupNames, sanitizeSnippets } from '../core/model'
import { TerminalContext } from '../core/scope'
import { ScopeMode } from '../core/search'
import { MissingValuesError, builtinNotice, isSecretName, parseTemplate, planVariables, rememberableValues, renderTemplate } from '../core/template'
import { buildTerminalInput, isMultiline } from '../core/input'
import { SnippetPickerModalComponent, SnippetPickerResult } from '../components/snippetPickerModal.component'
import { SnippetVariablesModalComponent, SnippetVariablesResult } from '../components/snippetVariablesModal.component'

const LAST_VALUES_KEY = 'snippetsLastValues'

// eslint-disable-next-line @typescript-eslint/no-type-alias
type TerminalTab = BaseTerminalTabComponent<any>

/** @hidden */
@Injectable({ providedIn: 'root' })
export class SnippetsService {
    private pickerOpen = false

    constructor (
        private app: AppService,
        private config: ConfigService,
        private ngbModal: NgbModal,
        private notifications: NotificationsService,
        private platform: PlatformService,
        private translate: TranslateService,
    ) { }

    /** The config file is hand-editable, so what comes out of it is cleaned up on every read */
    get snippets (): Snippet[] {
        return sanitizeSnippets(this.config.store.snippets.items)
    }

    get groups (): string[] {
        return sanitizeGroupNames(this.config.store.snippets.groups)
    }

    get defaultAction (): SnippetAction {
        return this.config.store.snippets.defaultAction === 'run' ? 'run' : 'insert'
    }

    get scopeMode (): ScopeMode {
        return this.config.store.snippets.scopeMode === 'rank' ? 'rank' : 'filter'
    }

    async save (snippets: Snippet[], groups: string[]): Promise<void> {
        this.config.store.snippets.items = snippets
        this.config.store.snippets.groups = groups
        const ids = new Set(snippets.map(x => x.id))
        const lastValues = this.loadLastValues()
        const kept = Object.fromEntries(Object.entries(lastValues).filter(([id]) => ids.has(id)))
        if (Object.keys(kept).length !== Object.keys(lastValues).length) {
            this.storeLastValues(kept)
        }
        await this.config.save()
    }

    newId (): string {
        return window.crypto.randomUUID()
    }

    openSettings (): void {
        const existing = this.app.tabs.find(tab => tab instanceof SettingsTabComponent) as SettingsTabComponent|undefined
        if (existing) {
            existing.activeTab = 'snippets'
            this.app.selectTab(existing)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'snippets' } })
        }
    }

    /** The terminal the user is looking at: the focused pane when the tab is split */
    getFocusedTerminal (): TerminalTab|null {
        let tab = this.app.activeTab
        if (tab instanceof SplitTabComponent) {
            tab = tab.getFocusedTab()
        }
        return tab instanceof BaseTerminalTabComponent ? tab : null
    }

    getTerminalPanes (tab: TerminalTab): TerminalTab[] {
        if (tab.parent instanceof SplitTabComponent) {
            return tab.parent.getAllTabs().filter((x): x is TerminalTab => x instanceof BaseTerminalTabComponent)
        }
        return [tab]
    }

    /**
     * The terminals a snippet sent to `tab` ends up in. The one place that decides it, so what
     * the picker announces and what send() does cannot drift apart.
     */
    getTargets (tab: TerminalTab): TerminalTab[] {
        let targets: TerminalTab[] = []
        if (this.config.store.snippets.sendToAllPanes) {
            targets = this.getTerminalPanes(tab)
        } else {
            // Honours the split tab's own "focus all panes" broadcast mode
            tab.forEachFocusedTerminalPane(x => targets.push(x))
        }
        return targets.filter(x => x.session?.open)
    }

    /**
     * Read off the tab's profile, without importing the protocol plugins: for SSH and Telnet
     * the profile's host, for a local shell this machine. A session that hopped elsewhere by
     * itself (ssh typed into a local shell) is not seen.
     */
    getContext (tab: TerminalTab): TerminalContext {
        const profile = tab.profile as { id?: string, type?: string, options?: Record<string, unknown> }
        const context: TerminalContext = { profileId: profile.id }
        const options = profile.options ?? {}
        if (profile.type === 'local') {
            try {
                context.host = os.hostname()
                context.user = os.userInfo().username
            } catch {
                // userInfo() throws for an account without a passwd entry; scoping just sees no user then
            }
            return context
        }
        if (typeof options.host === 'string' && options.host) {
            context.host = options.host
        }
        // The SSH session knows the name actually used when the profile leaves it to a prompt
        const authUsername = (tab as any).sshSession?.authUsername
        if (typeof authUsername === 'string' && authUsername) {
            context.user = authUsername
        } else if (typeof options.user === 'string' && options.user) {
            context.user = options.user
        }
        return context
    }

    /** @param target terminal to send to; the focused one when not given */
    async showPicker (target?: TerminalTab|null): Promise<void> {
        if (this.pickerOpen) {
            return
        }
        // Taken before the modal steals focus: this is where the snippet goes
        const tab = target ?? this.getFocusedTerminal()
        this.pickerOpen = true
        let result: SnippetPickerResult|null = null
        try {
            const modal = this.ngbModal.open(SnippetPickerModalComponent)
            const instance: SnippetPickerModalComponent = modal.componentInstance
            instance.snippets = this.snippets
            instance.context = tab ? this.getContext(tab) : null
            instance.scopeMode = this.scopeMode
            instance.defaultAction = this.defaultAction
            instance.hasTerminal = !!tab
            instance.targetCount = tab ? this.getTargets(tab).length : 0
            result = await modal.result.catch(() => null)
        } finally {
            this.pickerOpen = false
        }

        if (result?.manage) {
            this.openSettings()
            return
        }
        if (!result?.snippet) {
            this.refocus(tab)
            return
        }
        if (!tab) {
            this.notifications.error(this.translate.instant('No terminal is focused to send the snippet to'))
            return
        }
        await this.execute(result.snippet, result.action ?? this.defaultAction, tab)
    }

    async execute (snippet: Snippet, action: SnippetAction, tab: TerminalTab): Promise<void> {
        const template = parseTemplate(snippet.command)
        if (template.errors.length) {
            this.notifications.error(
                this.translate.instant('Snippet "{name}" was not sent: its text has errors', snippet),
                template.errors.map(x => x.message).join('\n'),
            )
            return
        }

        const builtins = await this.resolveBuiltins(tab, template.variables.map(x => x.name))
        const remember = !!this.config.store.snippets.rememberValues
        const plan = planVariables(template.variables, builtins, remember ? this.loadLastValues()[snippet.id] : {})
        let values = plan.values

        // Nothing to ask, but something taken from the terminal or the clipboard that has to be seen first
        const notice = builtinNotice(template.variables, plan.values, action)
        if (plan.prompt.length || notice) {
            const modal = this.ngbModal.open(SnippetVariablesModalComponent)
            const instance: SnippetVariablesModalComponent = modal.componentInstance
            instance.snippet = snippet
            instance.template = template
            instance.variables = plan.prompt
            instance.values = { ...plan.values }
            instance.action = action
            instance.notice = notice
            const result: SnippetVariablesResult|null = await modal.result.catch(() => null)
            if (!result) {
                this.refocus(tab)
                return
            }
            values = result.values
            action = result.action
        }

        try {
            const text = renderTemplate(template, values)
            if (remember) {
                const lastValues = this.loadLastValues()
                lastValues[snippet.id] = rememberableValues(template.variables, values)
                this.storeLastValues(lastValues)
            }
            await this.send(text, action, tab)
        } catch (error) {
            if (!(error instanceof MissingValuesError)) {
                throw error
            }
            // Names only, never the values: a secret may be among them
            this.notifications.error(
                this.translate.instant('Snippet "{name}" was not sent: a value is missing', snippet),
                error.names.map(x => `{{${x}}}`).join(', '),
            )
        }
    }

    /** Feeds ready text to the terminal(s) as input; nothing is echoed or logged by the plugin */
    async send (text: string, action: SnippetAction, tab: TerminalTab): Promise<void> {
        const targets = this.getTargets(tab)
        if (!targets.length) {
            this.notifications.error(this.translate.instant('Snippet was not sent: the terminal session is not running'))
            return
        }

        const run = action === 'run'
        const bracketed = (target: TerminalTab) =>
            !!this.config.store.terminal.bracketedPaste && !!target.frontend?.supportsBracketedPaste()

        if (!run && isMultiline(text) && targets.some(x => !bracketed(x))) {
            // Without bracketed paste nothing can keep the shell from running each line as it arrives
            const response = (await this.platform.showMessageBox({
                type: 'warning',
                message: this.translate.instant('Insert multiple lines?'),
                detail: this.translate.instant('Bracketed paste is not active in this terminal, so every line except the last will be executed immediately.'),
                buttons: [
                    this.translate.instant('Insert'),
                    this.translate.instant('Cancel'),
                ],
                defaultId: 1,
                cancelId: 1,
            })).response
            if (response !== 0) {
                this.refocus(tab)
                return
            }
        }

        for (const target of targets) {
            const data = buildTerminalInput(text, { run, bracketedPaste: bracketed(target) })
            if (data) {
                target.sendInput(data)
            }
        }
        this.refocus(tab)
    }

    private async resolveBuiltins (tab: TerminalTab, names: string[]): Promise<Record<string, string|null>> {
        const builtins: Record<string, string|null> = {}
        const context = this.getContext(tab)
        if (names.includes('@host')) {
            builtins['@host'] = context.host ?? null
        }
        if (names.includes('@user')) {
            builtins['@user'] = context.user ?? null
        }
        if (names.includes('@cwd')) {
            builtins['@cwd'] = null
            try {
                if (tab.session?.supportsWorkingDirectory()) {
                    builtins['@cwd'] = await tab.session.getWorkingDirectory()
                }
            } catch {
                // Asked for in the prompt instead
            }
        }
        if (names.includes('@clipboard')) {
            builtins['@clipboard'] = this.platform.readClipboard() || null
        }
        return builtins
    }

    private refocus (tab: TerminalTab|null): void {
        // After the modal has given focus back to wherever it was
        setTimeout(() => tab?.frontend?.focus())
    }

    /**
     * Last-used values are window state rather than settings: kept in localStorage like the
     * recent-profiles list, so using a snippet doesn't rewrite (and sync) the config file.
     * Secrets never get here, see rememberableValues(). Values stored by a version that did not
     * yet treat names like `password` as secret are dropped on the way in and are gone from the
     * storage with the next write.
     */
    private loadLastValues (): Record<string, Record<string, string>|undefined> {
        try {
            const parsed = JSON.parse(window.localStorage[LAST_VALUES_KEY] ?? '{}')
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                return {}
            }
            const result: Record<string, Record<string, string>|undefined> = {}
            for (const [id, values] of Object.entries(parsed)) {
                if (typeof values === 'object' && values !== null && !Array.isArray(values)) {
                    result[id] = Object.fromEntries(Object.entries(values as Record<string, string>).filter(([name]) => !isSecretName(name)))
                }
            }
            return result
        } catch {
            return {}
        }
    }

    private storeLastValues (values: Record<string, Record<string, string>|undefined>): void {
        window.localStorage[LAST_VALUES_KEY] = JSON.stringify(values)
    }
}
