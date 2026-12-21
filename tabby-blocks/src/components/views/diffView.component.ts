import { Component, Input, OnChanges } from '@angular/core'

import { DiffFile, DiffItem, DiffLine, SideRow, fileTitle, parseDiff, sideBySide } from '../../model/diff'
import { DiffPage, PAGE_ROWS, pageDiff } from '../../model/view'

interface FileView {
    file: DiffFile
    title: string
    side: SideRow[]
    unified: { hunk?: string, line?: DiffLine }[]
}

type ItemView = { kind: 'text', text: string } | { kind: 'file', view: FileView }

/** Files of a diff with collapsible headers, side by side or unified */
@Component({
    selector: 'blocks-diff-view',
    templateUrl: './diffView.component.pug',
    styleUrls: ['./views.component.scss'],
})
export class BlocksDiffViewComponent implements OnChanges {
    @Input() text = ''

    items: ItemView[] = []
    fileCount = 0
    collapsed = new Set<FileView>()
    unified = false
    /** Rows put on the page over all files; "Show more" adds more */
    budget = PAGE_ROWS
    page: DiffPage = { items: 0, limits: [], hidden: 0 }

    ngOnChanges (): void {
        const diff = parseDiff(this.text)
        this.fileCount = diff.files.length
        this.items = diff.items.map((item: DiffItem): ItemView => item.kind === 'text'
            ? { kind: 'text', text: item.lines.join('\n') }
            : { kind: 'file', view: this.fileView(item.file) })
        this.collapsed.clear()
        this.budget = PAGE_ROWS
        this.relimit()
    }

    private fileView (file: DiffFile): FileView {
        const unified: { hunk?: string, line?: DiffLine }[] = []
        for (const hunk of file.hunks) {
            unified.push({ hunk: hunk.header })
            for (const line of hunk.lines) {
                unified.push({ line })
            }
        }
        return { file, title: fileTitle(file), side: sideBySide(file), unified }
    }

    toggle (view: FileView): void {
        if (this.collapsed.has(view)) {
            this.collapsed.delete(view)
        } else {
            this.collapsed.add(view)
        }
        this.relimit()
    }

    setAll (collapsed: boolean): void {
        this.collapsed.clear()
        if (collapsed) {
            for (const item of this.items) {
                if (item.kind === 'file') {
                    this.collapsed.add(item.view)
                }
            }
        }
        this.relimit()
    }

    setUnified (unified: boolean): void {
        this.unified = unified
        this.relimit()
    }

    showMore (): void {
        this.budget += PAGE_ROWS
        this.relimit()
    }

    /** Works out which files, header lines and rows are on the page */
    relimit (): void {
        this.page = pageDiff(this.items.map(item => item.kind === 'text'
            ? { headers: 0, rows: 0, collapsed: false }
            : {
                headers: item.view.file.headers.length,
                rows: this.unified ? item.view.unified.length : item.view.side.length,
                collapsed: this.collapsed.has(item.view),
            }), this.budget)
    }

    statusLabel (file: DiffFile): string {
        return file.binary ? `${file.status}, binary` : file.status
    }
}
