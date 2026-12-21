import { Component, Input, OnChanges } from '@angular/core'

import { Delimited, ParsedTable, filterRows, numericValue, parseAnyTable, sortRows } from '../../model/table'
import { tablePageRows } from '../../model/view'

/** A table: click a header to sort (numbers by value), a filter box over all cells */
@Component({
    selector: 'blocks-table-view',
    templateUrl: './tableView.component.pug',
    styleUrls: ['./views.component.scss'],
})
export class BlocksTableViewComponent implements OnChanges {
    @Input() text = ''
    /** The command named a CSV/TSV file */
    @Input() delimited: Delimited|null = null

    table: ParsedTable|null = null
    rows: string[][] = []
    numeric: boolean[] = []
    sortColumn = -1
    descending = false
    filter = ''
    pageRows = 0
    shown = 0

    ngOnChanges (): void {
        this.table = parseAnyTable(this.text, this.delimited)
        this.pageRows = tablePageRows(this.table?.columns.length ?? 1)
        this.filter = ''
        this.sortColumn = -1
        this.descending = false
        // A column is numeric when most of its non-empty cells are numbers
        this.numeric = (this.table?.columns ?? []).map((_, i) => {
            const cells = (this.table?.rows ?? []).slice(0, 500).map(x => x[i] ?? '').filter(x => x.trim())
            return cells.length > 0 && cells.filter(x => numericValue(x) !== null).length >= cells.length * 0.8
        })
        this.apply()
    }

    sortBy (column: number): void {
        if (this.sortColumn === column) {
            if (this.descending) {
                this.sortColumn = -1
                this.descending = false
            } else {
                this.descending = true
            }
        } else {
            this.sortColumn = column
            this.descending = false
        }
        this.apply()
    }

    apply (): void {
        if (!this.table) {
            this.rows = []
            return
        }
        const filtered = filterRows(this.table.rows, this.filter)
        this.rows = this.sortColumn === -1 ? filtered : sortRows(filtered, this.sortColumn, this.descending)
        this.shown = this.pageRows
    }

    showMore (): void {
        this.shown += this.pageRows
    }
}
