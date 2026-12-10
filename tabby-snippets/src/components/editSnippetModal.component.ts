import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { PartialProfile, Profile, ProfilesService } from 'tabby-core'

import { Snippet, parseTags } from '../core/model'
import { ParsedTemplate, parseTemplate, renderPreview } from '../core/template'

interface ProfileChoice {
    id: string
    name: string
    description: string
}

/** @hidden */
@Component({
    templateUrl: './editSnippetModal.component.pug',
    styleUrls: ['./editSnippetModal.component.scss'],
})
export class EditSnippetModalComponent {
    /** Edited in place on a copy made by the caller */
    @Input() snippet: Snippet
    @Input() groups: string[] = []
    @Input() isNew = false
    tags = ''
    hostPattern = ''
    profileIds = new Set<string>()
    profiles: ProfileChoice[] = []
    template: ParsedTemplate = parseTemplate('')
    preview = ''
    syntaxExamples = ['{{name}}', '{{name:default}}', '{{env|dev|prod}}', '{{!secret}}', '{{@host}}', '{{@user}}', '{{@cwd}}', '{{@clipboard}}']

    constructor (
        private modalInstance: NgbActiveModal,
        private profilesService: ProfilesService,
    ) { }

    get canSave (): boolean {
        return !!this.snippet.name.trim() && !!this.snippet.command.trim()
    }

    async ngOnInit (): Promise<void> {
        this.tags = (this.snippet.tags ?? []).join(', ')
        this.hostPattern = this.snippet.scope?.hostPattern ?? ''
        this.profileIds = new Set(this.snippet.scope?.profileIds ?? [])
        this.onCommandChange()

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
    }

    onCommandChange (): void {
        this.template = parseTemplate(this.snippet.command)
        this.preview = renderPreview(this.template, {})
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
        const result: Snippet = {
            id: this.snippet.id,
            name: this.snippet.name.trim(),
            command: this.snippet.command,
        }
        if (this.snippet.group?.trim()) {
            result.group = this.snippet.group.trim()
        }
        const tags = parseTags(this.tags)
        if (tags.length) {
            result.tags = tags
        }
        if (this.snippet.description?.trim()) {
            result.description = this.snippet.description.trim()
        }
        if (this.profileIds.size || this.hostPattern.trim()) {
            result.scope = {}
            if (this.profileIds.size) {
                result.scope.profileIds = [...this.profileIds]
            }
            if (this.hostPattern.trim()) {
                result.scope.hostPattern = this.hostPattern.trim()
            }
        }
        this.modalInstance.close(result)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }
}
