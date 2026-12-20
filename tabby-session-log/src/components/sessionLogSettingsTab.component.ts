import { Component, HostBinding } from '@angular/core'
import { BaseComponent, ConfigService, PlatformService, ProfilesService, TranslateService } from 'tabby-core'

import { DEFAULT_TEMPLATE, renderFileName } from '../model/fileName'
import { AutoRecordRule, AutoRecordRuleType, normalizeRules, ruleKey } from '../model/rules'
import { SessionLogService } from '../services/sessionLog.service'

interface Choice {
    id: string
    name: string
}

/** @hidden */
@Component({
    templateUrl: './sessionLogSettingsTab.component.pug',
})
export class SessionLogSettingsTabComponent extends BaseComponent {
    rules: AutoRecordRule[] = []
    /** Keys of the rules confirmed on this computer */
    confirmed = new Set<string>()
    pendingCount = 0
    profiles: Choice[] = []
    groups: Choice[] = []
    newRuleType: AutoRecordRuleType = 'name'
    newRuleValue = ''
    defaultTemplate = DEFAULT_TEMPLATE

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        public sessionLog: SessionLogService,
        private platform: PlatformService,
        private profilesService: ProfilesService,
        private translate: TranslateService,
    ) {
        super()
        this.subscribeUntilDestroyed(config.changed$, () => this.refresh())
        this.refresh()
        void this.loadChoices()
    }

    get settings (): any { return this.config.store.sessionLog }

    get directory (): string {
        return this.sessionLog.getDirectory() ?? ''
    }

    get directoryInvalid (): boolean {
        return !!this.settings.directory && !this.sessionLog.getDirectory()
    }

    get fileNameExample (): string {
        const name = renderFileName(this.settings.fileNameTemplate, { title: 'bob@web-01: ~', profile: 'Web 01', host: 'web-01.example.com' }, new Date())
        return `${name}.${this.settings.format === 'cast' ? 'cast' : 'log'}`
    }

    refresh (): void {
        this.rules = normalizeRules(this.settings.autoRecord)
        this.confirmed = new Set(this.sessionLog.getConfirmedRules().map(ruleKey))
        this.pendingCount = this.rules.filter(x => this.isPending(x)).length
    }

    save (): void {
        this.config.save()
    }

    /** Number fields: an empty or negative value means "off" */
    saveNumber (key: string): void {
        const value = Number(this.settings[key])
        this.settings[key] = Number.isFinite(value) && value > 0 ? value : 0
        this.config.save()
    }

    async pickDirectory (): Promise<void> {
        const directory = await this.platform.pickDirectory()
        if (directory) {
            this.settings.directory = directory
            this.config.save()
        }
    }

    resetDirectory (): void {
        this.settings.directory = ''
        this.config.save()
    }

    describeRule (rule: AutoRecordRule): string {
        switch (rule.type) {
            case 'profile':
                return this.translate.instant('Profile: {name}', { name: this.profiles.find(x => x.id === rule.value)?.name ?? rule.value })
            case 'group':
                return this.translate.instant('Group: {name}', { name: this.groups.find(x => x.id === rule.value)?.name ?? rule.value })
            case 'name':
                return this.translate.instant('Profile name matches {pattern}', { pattern: rule.value })
            default:
                return this.translate.instant('Host matches {pattern}', { pattern: rule.value })
        }
    }

    onRuleTypeChange (): void {
        this.newRuleValue = ''
    }

    async addRule (): Promise<void> {
        const [rule] = normalizeRules([{ type: this.newRuleType, value: this.newRuleValue }])
        if (!rule as boolean || this.rules.some(x => x.type === rule.type && x.value === rule.value)) {
            return
        }
        // The first rule on this computer comes with the explanation
        if (!this.sessionLog.getConfirmedRules().length && !await this.explain()) {
            return
        }
        this.settings.autoRecord = [...this.rules, rule]
        this.sessionLog.confirmRules([rule])
        this.newRuleValue = ''
        this.config.save()
        this.refresh()
    }

    /** For rules that came with a synced or imported config */
    async confirmPending (): Promise<void> {
        if (await this.explain()) {
            this.sessionLog.confirmRules(this.rules)
            this.refresh()
        }
    }

    isPending (rule: AutoRecordRule): boolean {
        return !this.confirmed.has(ruleKey(rule))
    }

    private async explain (): Promise<boolean> {
        const response = (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Record matching tabs automatically?'),
            detail: this.translate.instant(
                'Every tab that matches a rule will be recorded to a file from the moment it opens, without asking, ' +
                'including tabs restored after a restart. The files hold everything those terminals print: file contents, ' +
                'command output and any secret a program shows. Redaction is best effort and covers plain text logs only. ' +
                'Recorded tabs carry a REC mark, and a notice appears when one starts.',
            ),
            buttons: [
                this.translate.instant('Record automatically'),
                this.translate.instant('Cancel'),
            ],
            defaultId: 1,
            cancelId: 1,
        })).response
        return response === 0
    }

    removeRule (rule: AutoRecordRule): void {
        this.settings.autoRecord = this.rules.filter(x => x !== rule)
        this.config.save()
    }

    private async loadChoices (): Promise<void> {
        const profiles = await this.profilesService.getProfiles({ includeBuiltin: true })
        this.profiles = profiles
            .filter(x => typeof x.id === 'string' && !!x.id)
            .map(x => ({ id: x.id!, name: x.name }))
            .sort((a, b) => a.name.localeCompare(b.name))
        this.groups = this.profilesService.getSyncProfileGroups()
            .filter(x => typeof x.id === 'string' && !!x.id)
            .map(x => ({ id: x.id, name: x.name }))
    }
}
