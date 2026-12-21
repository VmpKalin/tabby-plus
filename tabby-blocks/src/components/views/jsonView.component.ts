import { Component, Input, OnChanges } from '@angular/core'
import { NotificationsService, PlatformService } from 'tabby-core'

import { CHILDREN_PAGE, JsonDocument, JsonRow, allContainerIds, copyText, idsToDepth, jsonRows, parseJsonDocument, valueAt } from '../../model/json'
import { PAGE_ROWS } from '../../model/view'

/**
 * A collapsible JSON tree built from text bindings only. JSON lines are a list of trees, one per
 * line. Invalid JSON is shown as text with the place where it stops being JSON.
 */
@Component({
    selector: 'blocks-json-view',
    templateUrl: './jsonView.component.pug',
    styleUrls: ['./views.component.scss'],
})
export class BlocksJsonViewComponent implements OnChanges {
    @Input() text = ''

    document: JsonDocument|null = null
    roots: unknown[] = []
    /** Line numbers of JSON lines, by root */
    rootLines: number[] = []
    rows: JsonRow[] = []
    expanded = new Set<string>()
    shownChildren = new Map<string, number>()
    sortKeys = false
    maxRows = PAGE_ROWS
    truncatedRows = false

    constructor (
        private platform: PlatformService,
        private notifications: NotificationsService,
    ) { }

    ngOnChanges (): void {
        this.document = parseJsonDocument(this.text)
        if (this.document.kind === 'single') {
            this.roots = [this.document.value]
            this.rootLines = []
        } else if (this.document.kind === 'lines') {
            this.roots = this.document.values.map(x => x.value)
            this.rootLines = this.document.values.map(x => x.line)
        } else {
            this.roots = []
        }
        this.expanded = idsToDepth(this.roots, this.roots.length > 1 ? 1 : 2)
        this.shownChildren.clear()
        this.maxRows = PAGE_ROWS
        this.rebuild()
    }

    rebuild (): void {
        this.rows = jsonRows(this.roots, {
            expanded: this.expanded,
            sortKeys: this.sortKeys,
            shownChildren: this.shownChildren,
            maxRows: this.maxRows + 1,
        })
        this.truncatedRows = this.rows.length > this.maxRows
        if (this.truncatedRows) {
            this.rows.pop()
        }
    }

    toggle (row: JsonRow): void {
        if (row.more !== undefined) {
            const parent = row.id.substring(0, row.id.length - '|more'.length)
            this.shownChildren.set(parent, (this.shownChildren.get(parent) ?? CHILDREN_PAGE) + CHILDREN_PAGE)
        } else if (!row.expandable) {
            return
        } else if (this.expanded.has(row.id)) {
            this.expanded.delete(row.id)
        } else {
            this.expanded.add(row.id)
        }
        this.rebuild()
    }

    expandAll (): void {
        this.expanded = allContainerIds(this.roots)
        this.rebuild()
    }

    collapseAll (): void {
        this.expanded = new Set()
        this.rebuild()
    }

    toggleSort (): void {
        this.sortKeys = !this.sortKeys
        this.rebuild()
    }

    showMore (): void {
        this.maxRows += PAGE_ROWS
        this.rebuild()
    }

    rootLabel (row: JsonRow): string {
        return this.rootLines.length ? `line ${this.rootLines[row.root]}` : ''
    }

    copyPath (row: JsonRow): void {
        this.platform.setClipboard({ text: row.path })
        this.notifications.notice('Copied the path')
    }

    copyValue (row: JsonRow): void {
        const text = copyText(valueAt(this.roots[row.root], row.path))
        if (text === null) {
            this.notifications.notice('This value is nested too deeply to copy')
            return
        }
        this.platform.setClipboard({ text })
        this.notifications.notice('Copied the value')
    }

    trackRow (_index: number, row: JsonRow): string {
        return row.id
    }
}
