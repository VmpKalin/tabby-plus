export interface VisibleRange {
    /** First rendered row */
    start: number
    /** One past the last rendered row */
    end: number
    /** Pixels the rendered block is shifted down by */
    offset: number
    /** Height of the whole list, for the scrollbar */
    totalHeight: number
}

/** Which rows of a fixed-row-height list have to be in the DOM for this scroll position */
export function visibleRange (scrollTop: number, viewportHeight: number, rowHeight: number, total: number, overscan = 8): VisibleRange {
    const totalHeight = total * rowHeight
    if (total === 0 || rowHeight <= 0) {
        return { start: 0, end: 0, offset: 0, totalHeight: 0 }
    }
    const top = Math.max(0, Math.min(scrollTop, Math.max(0, totalHeight - viewportHeight)))
    const start = Math.max(0, Math.floor(top / rowHeight) - overscan)
    const end = Math.min(total, Math.ceil((top + Math.max(viewportHeight, rowHeight)) / rowHeight) + overscan)
    return { start, end, offset: start * rowHeight, totalHeight }
}

/** The scroll position that brings row `index` fully into view, moving as little as possible */
export function scrollTopToReveal (index: number, scrollTop: number, viewportHeight: number, rowHeight: number): number {
    const rowTop = index * rowHeight
    if (rowTop < scrollTop) {
        return rowTop
    }
    if (rowTop + rowHeight > scrollTop + viewportHeight) {
        return rowTop + rowHeight - viewportHeight
    }
    return scrollTop
}
