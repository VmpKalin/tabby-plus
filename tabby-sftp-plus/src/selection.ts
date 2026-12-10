export interface SelectionModifiers {
    /** Ctrl (Cmd on macOS): toggle one item */
    toggle?: boolean
    /** Shift: extend from the anchor */
    range?: boolean
}

/**
 * Multi-selection over a list of rows addressed by index.
 * The cursor is the row keyboard commands act from; the anchor is where a Shift range starts.
 */
export class ListSelection {
    cursor = -1
    private anchor = -1
    private selected = new Set<number>()

    get size (): number {
        return this.selected.size
    }

    has (index: number): boolean {
        return this.selected.has(index)
    }

    indexes (): number[] {
        return [...this.selected].sort((a, b) => a - b)
    }

    clear (): void {
        this.selected.clear()
        this.cursor = -1
        this.anchor = -1
    }

    click (index: number, modifiers: SelectionModifiers = {}): void {
        if (modifiers.range && this.anchor >= 0) {
            this.selectRange(this.anchor, index, !!modifiers.toggle)
        } else if (modifiers.toggle) {
            if (this.selected.has(index)) {
                this.selected.delete(index)
            } else {
                this.selected.add(index)
            }
            this.anchor = index
        } else {
            this.selected.clear()
            this.selected.add(index)
            this.anchor = index
        }
        this.cursor = index
    }

    /** A right click keeps a selection it lands inside, otherwise selects just that row */
    contextClick (index: number): void {
        if (!this.selected.has(index)) {
            this.click(index)
        } else {
            this.cursor = index
        }
    }

    /** Moves the cursor by `delta` rows (arrows, PageUp/Down, Home/End pass big deltas) */
    move (delta: number, total: number, modifiers: SelectionModifiers = {}): void {
        if (total <= 0) {
            this.clear()
            return
        }
        const from = this.cursor < 0 ? (delta > 0 ? -1 : total) : this.cursor
        const target = Math.max(0, Math.min(total - 1, from + delta))
        if (modifiers.range) {
            if (this.anchor < 0) {
                this.anchor = Math.max(0, this.cursor)
            }
            this.selectRange(this.anchor, target, false)
            this.cursor = target
        } else {
            this.click(target)
        }
    }

    selectAll (total: number): void {
        this.selected.clear()
        for (let i = 0; i < total; i++) {
            this.selected.add(i)
        }
        if (this.cursor < 0 && total > 0) {
            this.cursor = 0
        }
    }

    /** Selects exactly these rows, e.g. to restore a selection by name after a refresh */
    set (indexes: number[], cursor = indexes.length ? indexes[0] : -1): void {
        this.selected = new Set(indexes)
        this.cursor = cursor
        this.anchor = cursor
    }

    private selectRange (from: number, to: number, keepExisting: boolean): void {
        if (!keepExisting) {
            this.selected.clear()
        }
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
            this.selected.add(i)
        }
    }
}
