import { Component, Input, OnChanges } from '@angular/core'

import { isErrorLine } from '../../model/classify'
import { PAGE_ROWS } from '../../model/view'

interface PlainLine {
    text: string
    error: boolean
}

/** Text as it was, in monospace; error lines and stack frames marked when asked to */
@Component({
    selector: 'blocks-plain-view',
    templateUrl: './plainView.component.pug',
    styleUrls: ['./views.component.scss'],
})
export class BlocksPlainViewComponent implements OnChanges {
    @Input() text = ''
    @Input() highlightErrors = false

    lines: PlainLine[] = []
    shown = PAGE_ROWS
    errorCount = 0

    ngOnChanges (): void {
        const lines = this.text.split('\n')
        this.lines = lines.map(text => ({ text, error: this.highlightErrors && isErrorLine(text) }))
        this.errorCount = this.lines.filter(x => x.error).length
        this.shown = PAGE_ROWS
    }

    showMore (): void {
        this.shown += PAGE_ROWS
    }
}
