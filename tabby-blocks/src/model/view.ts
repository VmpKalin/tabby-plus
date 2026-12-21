/** Limits shared by the viewer's renderers, so a large snapshot never freezes the window */

/** Rows put on the page at once; "Show more" adds as many again */
export const PAGE_ROWS = 2000

/** Cells of a table put on the page at once */
const PAGE_CELLS = 10000

/** Rows of a table page: fewer the more columns there are */
export function tablePageRows (columns: number): number {
    return Math.max(1, Math.min(PAGE_ROWS, Math.floor(PAGE_CELLS / Math.max(1, columns))))
}

export interface DiffItemSize {
    /** Extended header lines */
    headers: number
    rows: number
    collapsed: boolean
}

export interface DiffPage {
    /** Items (files and texts between them) to put on the page */
    items: number
    limits: { headers: number, rows: number }[]
    /** Lines that did not fit, file titles included */
    hidden: number
}

/** Shares `budget` lines among the items, top to bottom. Every item costs one line, also when it is folded. */
export function pageDiff (sizes: DiffItemSize[], budget: number): DiffPage {
    const page: DiffPage = { items: 0, limits: [], hidden: 0 }
    let left = budget
    for (const size of sizes) {
        const wantedHeaders = size.collapsed ? 0 : size.headers
        const wantedRows = size.collapsed ? 0 : size.rows
        if (left <= 0) {
            page.hidden += 1 + wantedHeaders + wantedRows
            continue
        }
        page.items++
        left--
        const headers = Math.min(wantedHeaders, left)
        const rows = Math.min(wantedRows, left - headers)
        left -= headers + rows
        page.limits.push({ headers, rows })
        page.hidden += wantedHeaders - headers + wantedRows - rows
    }
    return page
}
