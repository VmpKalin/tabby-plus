import { Component, ElementRef, HostListener, Input, QueryList, ViewChild, ViewChildren } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import { Snippet, SnippetAction } from '../core/model'
import { BuiltinNotice, ParsedTemplate, VariableSpec, renderPreview, showControlCharacters } from '../core/template'

export interface SnippetVariablesResult {
    values: Record<string, string>
    action: SnippetAction
}

/**
 * Asks for all of a snippet's variables at once. Secret values live in this component only
 * until it closes: the caller gets them in the result and the preview shows a mask.
 * @hidden
 */
@Component({
    templateUrl: './snippetVariablesModal.component.pug',
    styleUrls: ['./snippetVariablesModal.component.scss'],
})
export class SnippetVariablesModalComponent {
    @Input() snippet: Snippet
    @Input() template: ParsedTemplate
    /** The variables to ask for; `values` may hold more (built-ins resolved from the tab) */
    @Input() variables: VariableSpec[] = []
    @Input() values: Record<string, string> = {}
    @Input() action: SnippetAction = 'insert'
    /** Why the dialog is shown although every value could be filled in, see builtinNotice() */
    @Input() notice: BuiltinNotice|null = null
    @ViewChildren('field') fields: QueryList<ElementRef>
    @ViewChild('primary') primaryButton: ElementRef

    constructor (private modalInstance: NgbActiveModal) { }

    get alternateAction (): SnippetAction {
        return this.action === 'insert' ? 'run' : 'insert'
    }

    get preview (): string {
        // Escape sequences and the like would be invisible in the preview, and they are the reason to look
        return showControlCharacters(renderPreview(this.template, this.values))
    }

    ngAfterViewInit (): void {
        // With nothing to fill in the dialog is a confirmation; focus has to be inside it for the keys to work
        setTimeout(() => (this.fields.get(0) ?? this.primaryButton).nativeElement.focus())
    }

    @HostListener('keydown', ['$event']) onKeyDown (event: KeyboardEvent): void {
        if (event.key !== 'Enter' || event.isComposing) {
            return
        }
        if (event.repeat) {
            // Enter still held down from the picker must not confirm this dialog as well.
            // Prevented, so a focused button does not take it as a click either.
            event.preventDefault()
            return
        }
        const onButton = (event.target as HTMLElement|null)?.tagName === 'BUTTON'
        if (event.ctrlKey || event.metaKey) {
            event.preventDefault()
            this.submit(this.alternateAction)
        } else if (!onButton) {
            // A focused button handles its own Enter; anywhere else Enter is the primary action
            event.preventDefault()
            this.submit(this.action)
        }
    }

    submit (action: SnippetAction): void {
        const result: SnippetVariablesResult = { values: { ...this.values }, action }
        this.modalInstance.close(result)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }

    trackByName (_index: number, variable: VariableSpec): string {
        return variable.name
    }
}
