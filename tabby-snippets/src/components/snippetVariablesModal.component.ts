import { Component, ElementRef, HostListener, Input, QueryList, ViewChildren } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import { Snippet, SnippetAction } from '../core/model'
import { ParsedTemplate, VariableSpec, renderPreview } from '../core/template'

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
    @ViewChildren('field') fields: QueryList<ElementRef>

    constructor (private modalInstance: NgbActiveModal) { }

    get alternateAction (): SnippetAction {
        return this.action === 'insert' ? 'run' : 'insert'
    }

    get preview (): string {
        return renderPreview(this.template, this.values)
    }

    ngAfterViewInit (): void {
        setTimeout(() => this.fields.get(0)?.nativeElement.focus())
    }

    @HostListener('keydown', ['$event']) onKeyDown (event: KeyboardEvent): void {
        if (event.key !== 'Enter' || event.isComposing) {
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
