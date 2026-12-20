import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { ConfigService, PartialProfile, Profile, ProfilesService, TranslateService } from 'tabby-core'

import { Preview, buildPreview } from '../model/preview'
import { RegexCheck, checkRegex, regexFlags } from '../model/regexSafety'
import { readSettings } from '../model/settings'
import { MAX_NAME_LENGTH, MAX_REGEX_LENGTH, MAX_TEMPLATE_LENGTH, PALETTE, Trigger, resolveColor } from '../model/trigger'

interface Choice {
    id: string
    name: string
    description: string
}

const CUSTOM = 'custom'

/** @hidden */
@Component({
    templateUrl: './editTriggerModal.component.pug',
    styleUrls: ['./editTriggerModal.component.scss'],
})
export class EditTriggerModalComponent {
    /** Edited in place on a copy made by the caller */
    @Input() trigger: Trigger
    @Input() isNew = false

    check: RegexCheck = checkRegex('')
    sample = 'build finished\nERROR: disk full\nwarning: 2 tests FAILED'
    preview: Preview|null = null
    summary = ''
    previewStyle: Record<string, string> = {}

    palette = Object.keys(PALETTE)
    foregroundChoice = ''
    backgroundChoice = ''
    foregroundCustom = '#ffffff'
    backgroundCustom = '#d13438'

    profiles: Choice[] = []
    groups: Choice[] = []
    profileIds = new Set<string>()

    maxNameLength = MAX_NAME_LENGTH
    maxRegexLength = MAX_REGEX_LENGTH
    maxTemplateLength = MAX_TEMPLATE_LENGTH

    constructor (
        private modalInstance: NgbActiveModal,
        private config: ConfigService,
        private profilesService: ProfilesService,
        private translate: TranslateService,
    ) { }

    get canSave (): boolean {
        return this.check.ok && this.colorsValid
    }

    get colorsValid (): boolean {
        return (this.foregroundChoice !== CUSTOM || !!resolveColor(this.foregroundCustom)) &&
            (this.backgroundChoice !== CUSTOM || !!resolveColor(this.backgroundCustom))
    }

    async ngOnInit (): Promise<void> {
        const isCustom = (value: string): boolean => !!value && !Object.prototype.hasOwnProperty.call(PALETTE, value)
        const { foreground, background } = this.trigger.highlight
        this.foregroundChoice = isCustom(foreground) ? CUSTOM : foreground
        this.backgroundChoice = isCustom(background) ? CUSTOM : background
        if (isCustom(foreground)) {
            this.foregroundCustom = foreground
        }
        if (isCustom(background)) {
            this.backgroundCustom = background
        }
        this.profileIds = new Set(this.trigger.scope.profileIds)
        this.update()

        const profiles: PartialProfile<Profile>[] = await this.profilesService.getProfiles()
        this.profiles = profiles
            .filter(x => !!x.id && !x.isTemplate)
            .map(x => ({ id: x.id!, name: x.name, description: this.profilesService.getDescription(x) ?? '' }))
        // A profile deleted since stays listed, so the scope can be seen and cleared
        for (const id of this.profileIds) {
            if (!this.profiles.some(x => x.id === id)) {
                this.profiles.push({ id, name: id, description: '' })
            }
        }
        const groups = await this.profilesService.getProfileGroups()
        this.groups = groups
            .filter(x => !!x.id)
            .map(x => ({ id: x.id!, name: x.name, description: '' }))
        if (this.trigger.scope.group && !this.groups.some(x => x.id === this.trigger.scope.group)) {
            this.groups.push({ id: this.trigger.scope.group, name: this.trigger.scope.group, description: '' })
        }
    }

    /** Re-checks the pattern and redoes the preview; nothing runs unless the check passes */
    update (): void {
        this.trigger.highlight.foreground = this.color(this.foregroundChoice, this.foregroundCustom)
        this.trigger.highlight.background = this.color(this.backgroundChoice, this.backgroundCustom)
        this.check = checkRegex(this.trigger.regex, this.trigger.caseInsensitive)
        this.preview = null
        this.previewStyle = {}
        if (!this.check.ok) {
            return
        }
        const settings = readSettings(this.config.store?.triggers)
        const limit = Math.min(settings.maxLineLength, this.check.lineLimit ?? settings.maxLineLength)
        try {
            const regex = new RegExp(this.trigger.regex, regexFlags(this.trigger.caseInsensitive))
            this.preview = buildPreview(regex, this.sample, limit, settings.maxMatchesPerLine)
            this.summary = this.translate.instant('{matches} matches on {matchedLines} lines', this.preview)
        } catch {
            this.preview = null
        }
        if (this.trigger.highlight.enabled) {
            const foreground = resolveColor(this.trigger.highlight.foreground)
            const background = resolveColor(this.trigger.highlight.background)
            this.previewStyle = {
                ...foreground ? { color: foreground } : {},
                ...background ? { 'background-color': background } : {},
            }
        }
    }

    toggleProfile (id: string): void {
        if (this.profileIds.has(id)) {
            this.profileIds.delete(id)
        } else {
            this.profileIds.add(id)
        }
    }

    save (): void {
        if (!this.canSave) {
            return
        }
        this.update()
        this.trigger.name = this.trigger.name.trim() || this.trigger.regex.slice(0, 40)
        this.trigger.scope.profileIds = [...this.profileIds]
        this.modalInstance.close(this.trigger)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }

    private color (choice: string, custom: string): string {
        return choice === CUSTOM ? resolveColor(custom) ?? '' : choice
    }
}
