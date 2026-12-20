import { Component, ElementRef, HostListener, Input, QueryList, ViewChildren } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

import { Snippet, SnippetAction } from '../core/model'
import { TerminalContext } from '../core/scope'
import { ScopeMode, SnippetMatch, searchSnippets } from '../core/search'

export interface SnippetPickerResult {
    snippet?: Snippet
    action?: SnippetAction
    manage?: boolean
}

/** @hidden */
@Component({
    templateUrl: './snippetPickerModal.component.pug',
    styleUrls: ['./snippetPickerModal.component.scss'],
})
export class SnippetPickerModalComponent {
    @Input() snippets: Snippet[] = []
    @Input() context: TerminalContext|null = null
    @Input() scopeMode: ScopeMode = 'filter'
    @Input() defaultAction: SnippetAction = 'insert'
    @Input() hasTerminal = true
    /** Number of terminals the snippet will go to, as SnippetsService.getTargets() counts them */
    @Input() targetCount = 0
    filter = ''
    matches: SnippetMatch[] = []
    selectedIndex = 0
    @ViewChildren('item') itemChildren: QueryList<ElementRef>

    constructor (private modalInstance: NgbActiveModal) { }

    get alternateAction (): SnippetAction {
        return this.defaultAction === 'insert' ? 'run' : 'insert'
    }

    ngOnInit (): void {
        this.onFilterChange()
    }

    @HostListener('keydown', ['$event']) onKeyDown (event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            this.close()
            return
        }
        if (!this.matches.length) {
            return
        }
        if (event.key === 'PageUp') {
            this.selectedIndex = Math.max(0, this.selectedIndex - 10)
        } else if (event.key === 'PageDown') {
            this.selectedIndex = Math.min(this.matches.length - 1, this.selectedIndex + 10)
        } else if (event.key === 'ArrowUp') {
            this.selectedIndex = (this.selectedIndex - 1 + this.matches.length) % this.matches.length
        } else if (event.key === 'ArrowDown') {
            this.selectedIndex = (this.selectedIndex + 1) % this.matches.length
        } else if (event.key === 'Enter') {
            event.preventDefault()
            if (event.repeat) {
                // A held-down Enter must not pick a snippet (and then confirm the next dialog)
                return
            }
            this.select(this.matches[this.selectedIndex], event)
            return
        } else {
            return
        }
        event.preventDefault()
        // Rendered rows only exist after change detection has caught up with the new index
        setTimeout(() => {
            this.itemChildren.get(this.selectedIndex)?.nativeElement.scrollIntoView({ block: 'nearest' })
        })
    }

    onFilterChange (): void {
        this.matches = searchSnippets(this.snippets, this.filter, this.context, { scopeMode: this.scopeMode })
        this.selectedIndex = 0
    }

    /** Group headers only make sense while the list is in its stored order */
    showGroupHeader (index: number): boolean {
        if (this.filter.trim()) {
            return false
        }
        return index === 0 || this.sectionOf(this.matches[index]) !== this.sectionOf(this.matches[index - 1])
    }

    sectionOf (match: SnippetMatch): string {
        if (match.scope === 'match') {
            return '\u0000match'
        }
        if (match.scope === 'mismatch') {
            return '\u0000mismatch'
        }
        return match.snippet.group ?? ''
    }

    oneLine (command: string): string {
        return command.trim().replace(/\s*[\r\n]+\s*/g, ' ⏎ ')
    }

    /** Enter does the default action; Ctrl, Cmd or Shift with Enter (or with a click) does the other one */
    select (match: SnippetMatch, event?: KeyboardEvent|MouseEvent): void {
        const alternate = !!event && (event.ctrlKey || event.metaKey || event.shiftKey)
        this.modalInstance.close({
            snippet: match.snippet,
            action: alternate ? this.alternateAction : this.defaultAction,
        })
    }

    manage (): void {
        this.modalInstance.close({ manage: true })
    }

    close (): void {
        this.modalInstance.dismiss()
    }
}
