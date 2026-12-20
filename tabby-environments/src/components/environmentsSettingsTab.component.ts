import { Component, HostBinding } from '@angular/core'
import { BaseComponent, ConfigService, PartialProfile, PlatformService, Profile, ProfilesService, TranslateService } from 'tabby-core'

import {
    CONFIRM_MODES, ConfirmMode, Environment, EnvironmentRule, RULE_FIELDS, RuleField, SUGGESTED_RULES,
    defaultLabel, newEnvironmentId, ruleValueError,
} from '../model/environments'
import { DEFAULT_DANGEROUS_PATTERNS, MAX_PATTERNS, PatternProblem, PatternSet, isPatternLine } from '../model/patterns'
import { EnvironmentsService } from '../services/environments.service'

/** @hidden */
@Component({
    templateUrl: './environmentsSettingsTab.component.pug',
    styleUrls: ['./environmentsSettingsTab.component.scss'],
})
export class EnvironmentsSettingsTabComponent extends BaseComponent {
    environments: Environment[] = []
    rules: EnvironmentRule[] = []
    profiles: PartialProfile<Profile>[] = []
    confirmModes = CONFIRM_MODES
    ruleFields = RULE_FIELDS

    patternsText = ''
    patternProblems: PatternProblem[] = []
    patternCount = 0
    patternsDirty = false
    sample = ''
    sampleResult: string|null = null

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        private service: EnvironmentsService,
        private profilesService: ProfilesService,
        private platform: PlatformService,
        private translate: TranslateService,
    ) {
        super()
        this.subscribeUntilDestroyed(config.changed$, () => this.refresh())
        this.refresh()
        this.loadPatterns()
        this.profilesService.getProfiles({ includeBuiltin: false }).then(profiles => {
            this.profiles = profiles.filter(x => !!x.id && !x.isTemplate)
        }).catch(() => null)
    }

    refresh (): void {
        this.environments = this.service.environments
        this.rules = this.service.rules
    }

    /** Rule rows still without a value stay on screen and out of the config */
    async save (): Promise<void> {
        const shown = this.rules
        await this.service.saveEnvironments(this.environments, shown.filter(x => x.value.trim()))
        this.rules = shown
    }

    // Environments

    confirmLabel (mode: ConfirmMode): string {
        return {
            off: this.translate.instant('Never ask'),
            dangerous: this.translate.instant('Ask before dangerous commands'),
            always: this.translate.instant('Ask before every command'),
        }[mode]
    }

    async addEnvironment (): Promise<void> {
        const name = this.translate.instant('New environment')
        this.environments = [...this.environments, {
            id: newEnvironmentId(name, this.environments),
            name,
            label: 'NEW',
            color: '#3e63dd',
            confirm: 'off',
        }]
        await this.save()
    }

    /** An empty name or label would drop the environment or its badge: fall back instead */
    async environmentEdited (environment: Environment): Promise<void> {
        environment.name = environment.name.trim() || environment.id
        environment.label = environment.label.trim() || defaultLabel(environment.name)
        await this.save()
    }

    async deleteEnvironment (environment: Environment): Promise<void> {
        const used = this.rules.filter(x => x.environment === environment.id).length
        const response = (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Delete the environment "{name}"?', environment),
            detail: used ? this.translate.instant('Its {count} rules are deleted with it.', { count: used }) : undefined,
            buttons: [this.translate.instant('Delete'), this.translate.instant('Keep')],
            defaultId: 1,
            cancelId: 1,
        })).response
        if (response === 0) {
            this.environments = this.environments.filter(x => x !== environment)
            this.rules = this.rules.filter(x => x.environment !== environment.id)
            await this.save()
        }
    }

    // Rules

    fieldLabel (field: RuleField): string {
        return {
            profile: this.translate.instant('Profile is'),
            group: this.translate.instant('Profile group matches'),
            name: this.translate.instant('Profile name matches'),
            host: this.translate.instant('Host matches'),
        }[field]
    }

    ruleError (rule: EnvironmentRule): string|null {
        if (!rule.value.trim()) {
            return this.translate.instant('Empty: this rule is not saved')
        }
        return ruleValueError(rule.field, rule.value)
    }

    get canAddRule (): boolean {
        return this.environments.length > 0
    }

    addRule (): void {
        if (this.canAddRule) {
            // Saved once it has a value
            this.rules = [...this.rules, { environment: this.environments[0].id, field: 'host', value: '' }]
        }
    }

    async addSuggestedRules (): Promise<void> {
        const ids = new Set(this.environments.map(x => x.id))
        const has = (rule: EnvironmentRule) => this.rules.some(x => x.environment === rule.environment && x.field === rule.field && x.value === rule.value)
        this.rules = [...this.rules, ...SUGGESTED_RULES.filter(x => ids.has(x.environment) && !has(x))]
        await this.save()
    }

    async ruleFieldChanged (rule: EnvironmentRule): Promise<void> {
        rule.value = ''
        await this.ruleEdited()
    }

    async ruleEdited (): Promise<void> {
        await this.save()
    }

    async moveRule (index: number, delta: -1|1): Promise<void> {
        const to = index + delta
        if (to < 0 || to >= this.rules.length) {
            return
        }
        const rules = [...this.rules]
        ;[rules[index], rules[to]] = [rules[to], rules[index]]
        this.rules = rules
        await this.ruleEdited()
    }

    async deleteRule (index: number): Promise<void> {
        this.rules = this.rules.filter((_, i) => i !== index)
        await this.ruleEdited()
    }

    trackByIndex (index: number): number {
        return index
    }

    // Dangerous patterns

    loadPatterns (): void {
        this.patternsText = this.service.patternSources.join('\n')
        this.patternsDirty = false
        this.checkPatterns()
    }

    private patternLines (): string[] {
        return this.patternsText.split('\n').map(x => x.trim()).filter(isPatternLine).slice(0, MAX_PATTERNS)
    }

    checkPatterns (): void {
        const set = new PatternSet(this.patternLines())
        this.patternProblems = set.problems
        this.patternCount = set.size
        this.trySample()
    }

    patternsEdited (): void {
        this.patternsDirty = true
        this.checkPatterns()
    }

    async savePatterns (): Promise<void> {
        await this.service.savePatterns(this.patternLines())
        this.loadPatterns()
    }

    async resetPatterns (): Promise<void> {
        const response = (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Replace the list with the built-in patterns?'),
            detail: this.translate.instant('Your own patterns and changes are lost.'),
            buttons: [this.translate.instant('Replace'), this.translate.instant('Keep')],
            defaultId: 1,
            cancelId: 1,
        })).response
        if (response === 0) {
            await this.service.savePatterns(DEFAULT_DANGEROUS_PATTERNS)
            this.loadPatterns()
        }
    }

    /** Tries a command line against the list as it is in the box, saved or not */
    trySample (): void {
        this.sampleResult = this.sample.trim() ? new PatternSet(this.patternLines()).match(this.sample) : null
    }

    get slowPatterns (): string[] {
        return this.service.patterns.slowPatterns
    }
}
