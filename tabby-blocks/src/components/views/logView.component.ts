import { Component, Input, OnChanges } from '@angular/core'

import { LOG_LEVELS, LogLevel, logLevel } from '../../model/log'
import { PAGE_ROWS } from '../../model/view'

interface LogLine {
    text: string
    level: LogLevel|null
}

/** Log lines coloured by level, with a filter by level and text */
@Component({
    selector: 'blocks-log-view',
    templateUrl: './logView.component.pug',
    styleUrls: ['./views.component.scss'],
})
export class BlocksLogViewComponent implements OnChanges {
    @Input() text = ''

    levels = LOG_LEVELS
    lines: LogLine[] = []
    visible: LogLine[] = []
    counts: Partial<Record<LogLevel, number>> = {}
    hidden = new Set<LogLevel|'none'>()
    filter = ''
    shown = PAGE_ROWS

    ngOnChanges (): void {
        // A line without a level (a stack frame, a continuation) takes the level of the line above
        let previous: LogLevel|null = null
        this.counts = {}
        this.lines = this.text.split('\n').map(text => {
            const own = logLevel(text)
            const level = own ?? (text.trim() && /^\s/.test(text) ? previous : null)
            if (own) {
                previous = own
                this.counts[own] = (this.counts[own] ?? 0) + 1
            }
            return { text, level }
        })
        this.apply()
    }

    toggle (level: LogLevel): void {
        if (this.hidden.has(level)) {
            this.hidden.delete(level)
        } else {
            this.hidden.add(level)
        }
        this.apply()
    }

    apply (): void {
        const needle = this.filter.trim().toLowerCase()
        this.visible = this.lines.filter(line =>
            !this.hidden.has(line.level ?? 'none') && (!needle || line.text.toLowerCase().includes(needle)))
        this.shown = PAGE_ROWS
    }

    showMore (): void {
        this.shown += PAGE_ROWS
    }
}
