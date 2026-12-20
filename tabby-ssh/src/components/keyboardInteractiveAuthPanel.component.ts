import { Component, Input, Output, EventEmitter, ViewChildren, ElementRef, ChangeDetectionStrategy, OnInit, AfterViewInit, ChangeDetectorRef, QueryList } from '@angular/core'
import { PlatformService } from 'tabby-core'
import { KeyboardInteractivePrompt } from '../session/ssh'
import { SSHProfile } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { enterAction, firstEmptyIndex, promptLabel } from '../session/keyboardInteractive'

const PROMPT_URL_REGEX = /https?:\/\/[^\s<>"']+/g
const TRAILING_PROMPT_URL_PUNCTUATION = /[),.;:!?]+$/

interface PromptPart {
    text: string
    url?: string
}

interface PromptField {
    label: PromptPart[]
    echo: boolean
}

@Component({
    selector: 'keyboard-interactive-auth-panel',
    templateUrl: './keyboardInteractiveAuthPanel.component.pug',
    styleUrls: ['./keyboardInteractiveAuthPanel.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class KeyboardInteractiveAuthComponent implements OnInit, AfterViewInit {
    @Input() profile: SSHProfile
    @Input() prompt: KeyboardInteractivePrompt
    /** Kept for API compatibility: all prompts of a round are shown at once now */
    @Input() step = 0
    @Output() done = new EventEmitter()
    @ViewChildren('input') inputs: QueryList<ElementRef<HTMLInputElement>>
    remember = false
    fields: PromptField[] = []
    instruction: PromptPart[] = []
    /** A password-like prompt exists in this round, so "Save password" makes sense */
    hasPasswordPrompt = false

    constructor (
        private passwordStorage: PasswordStorageService,
        private platform: PlatformService,
        private cdr: ChangeDetectorRef,
    ) {}

    async ngOnInit (): Promise<void> {
        this.fields = this.prompt.prompts.map(p => ({
            label: this.parsePromptText(promptLabel(p.prompt)),
            echo: p.echo ?? false,
        }))
        this.instruction = this.prompt.instruction ? this.parsePromptText(this.prompt.instruction) : []
        this.hasPasswordPrompt = this.prompt.prompts.some((_p, i) => this.prompt.isAPasswordPrompt(i))

        if (!this.hasPasswordPrompt || !this.prompt.allowStoredPassword) {
            return
        }
        // Look the password up for the account that is actually being authenticated:
        // the user name may have been typed in at connect time, and the prompt may belong to a jump host.
        const savedPassword = await this.passwordStorage.loadPassword(this.prompt.profile ?? this.profile, this.prompt.username ?? undefined)
        if (savedPassword != null) {
            for (let i = 0; i < this.prompt.prompts.length; i++) {
                if (this.prompt.isAPasswordPrompt(i) && !this.prompt.responses[i]) {
                    this.prompt.responses[i] = savedPassword
                }
            }
            this.cdr.markForCheck()
            setTimeout(() => this.focusField(firstEmptyIndex(this.prompt.responses)))
        }
    }

    ngAfterViewInit (): void {
        setTimeout(() => this.focusField(firstEmptyIndex(this.prompt.responses)))
    }

    get title (): string {
        const account = this.prompt.username ? `${this.prompt.username}@` : ''
        const host = (this.prompt.profile ?? this.profile).options.host
        return `${account}${host}`
    }

    parsePromptText (text: string): PromptPart[] {
        const parts: PromptPart[] = []
        let lastIndex = 0

        for (const match of text.matchAll(PROMPT_URL_REGEX)) {
            const matchedText = match[0]
            const matchIndex = match.index ?? 0
            const punctuationMatch = TRAILING_PROMPT_URL_PUNCTUATION.exec(matchedText)
            const trailingPunctuation = punctuationMatch?.[0] ?? ''
            const url = trailingPunctuation ? matchedText.slice(0, -trailingPunctuation.length) : matchedText

            if (matchIndex > lastIndex) {
                parts.push({ text: text.slice(lastIndex, matchIndex) })
            }

            if (this.isPromptUrl(url)) {
                parts.push({ text: url, url })
                if (trailingPunctuation) {
                    parts.push({ text: trailingPunctuation })
                }
            } else {
                parts.push({ text: matchedText })
            }

            lastIndex = matchIndex + matchedText.length
        }

        if (lastIndex < text.length) {
            parts.push({ text: text.slice(lastIndex) })
        }

        return parts.length ? parts : [{ text }]
    }

    openPromptLink (url: string|undefined, event: Event): void {
        event.preventDefault()

        if (url) {
            this.platform.openExternal(url)
        }
    }

    /** Enter moves to the next field and submits from the last one. */
    onEnter (index: number, event: Event): void {
        event.preventDefault()
        if (enterAction(index, this.fields.length) === 'submit') {
            this.submit()
        } else {
            this.focusField(index + 1)
        }
    }

    submit (): void {
        // The session stores the password only after authentication has succeeded.
        this.prompt.remember = this.hasPasswordPrompt && this.remember
        this.prompt.respond()
        this.done.emit()
    }

    cancel (): void {
        this.prompt.reject()
        this.done.emit()
    }

    trackByIndex (index: number): number {
        return index
    }

    private focusField (index: number): void {
        const input = this.inputs.get(index)?.nativeElement
        input?.focus()
        input?.select()
    }

    private isPromptUrl (url: string): boolean {
        try {
            const parsedUrl = new URL(url)
            return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:'
        } catch {
            return false
        }
    }
}
