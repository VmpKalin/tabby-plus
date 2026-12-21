/** Unified diffs (`git diff`, `git show`, `git log -p`, `diff -u`): files, hunks and side-by-side rows. */

export type DiffLineKind = 'context'|'add'|'del'

export interface DiffLine {
    kind: DiffLineKind
    text: string
    oldNumber: number|null
    newNumber: number|null
    /** "\ No newline at end of file" followed this line */
    noNewline: boolean
}

export interface DiffHunk {
    header: string
    lines: DiffLine[]
}

export type DiffFileStatus = 'modified'|'added'|'deleted'|'renamed'|'copied'

export interface DiffFile {
    oldPath: string|null
    newPath: string|null
    status: DiffFileStatus
    binary: boolean
    /** Extended header lines (`index`, `similarity index`, `old mode`, ...) */
    headers: string[]
    hunks: DiffHunk[]
    additions: number
    deletions: number
}

export type DiffItem =
    | { kind: 'text', lines: string[] }
    | { kind: 'file', file: DiffFile }

export interface ParsedDiff {
    items: DiffItem[]
    files: DiffFile[]
}

const HUNK = /^@@@? -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?(?: \+\d+(?:,\d+)?)? @@@?(.*)$/
const GIT_HEADER = /^diff --git (.*)$/
const EXTENDED = /^(old mode|new mode|deleted file mode|new file mode|similarity index|dissimilarity index|rename from|rename to|copy from|copy to|index) ?(.*)$/

/** `a/src/x.ts` → `src/x.ts`, `/dev/null` → null, a tab and timestamp after the name dropped */
export function diffPath (raw: string, prefix: 'a/'|'b/'): string|null {
    let path = raw.split('\t')[0].trim()
    if (path.startsWith('"') && path.endsWith('"') && path.length > 1) {
        try {
            path = JSON.parse(path)
        } catch {
            path = path.slice(1, -1)
        }
    }
    if (path === '/dev/null') {
        return null
    }
    return path.startsWith(prefix) ? path.substring(2) : path
}

/** Paths from `diff --git a/x b/y` when nothing better comes; ambiguous with spaces, so only a fallback */
function gitHeaderPaths (rest: string): [string|null, string|null] {
    const split = rest.indexOf(' b/')
    if (rest.startsWith('a/') && split > 0) {
        return [rest.substring(2, split), rest.substring(split + 3)]
    }
    return [null, null]
}

/** Reads a diff line by line; `lines` is only looked ahead in for the `+++` after a `---` */
class DiffParser {
    readonly items: DiffItem[] = []
    readonly files: DiffFile[] = []
    private file: DiffFile|null = null
    private hunk: DiffHunk|null = null
    /** Lines still to come in the hunk, by its header */
    private oldLeft = 0
    private newLeft = 0
    private oldNumber = 0
    private newNumber = 0
    private inBinaryPatch = false
    private text: string[] = []

    constructor (private lines: string[]) { }

    parse (): ParsedDiff {
        for (let i = 0; i < this.lines.length; i++) {
            const line = this.lines[i].replace(/\r$/, '')
            if (this.hunkLine(line) || this.gitHeader(line) || this.binaryData(line) || this.hunkHeader(line)) {
                continue
            }
            if (this.fileHeader(line, i)) {
                i++
                continue
            }
            if (!this.extendedHeader(line)) {
                // Commit headers and messages of `git show` / `git log -p`, `diff -r` lines
                this.finishFile()
                this.text.push(line)
            }
        }
        this.finishFile()
        // Trailing blank lines are noise
        while (this.text.length && !this.text[this.text.length - 1].trim()) {
            this.text.pop()
        }
        this.flushText()
        return { items: this.items, files: this.files }
    }

    private flushText (): void {
        if (this.text.length) {
            this.items.push({ kind: 'text', lines: this.text })
            this.text = []
        }
    }

    private startFile (): DiffFile {
        this.finishFile()
        this.flushText()
        const file: DiffFile = { oldPath: null, newPath: null, status: 'modified', binary: false, headers: [], hunks: [], additions: 0, deletions: 0 }
        this.file = file
        this.files.push(file)
        this.items.push({ kind: 'file', file })
        return file
    }

    private finishFile (): void {
        const file = this.file
        if (file?.status === 'modified') {
            if (file.oldPath === null && file.newPath !== null) {
                file.status = 'added'
            } else if (file.newPath === null && file.oldPath !== null) {
                file.status = 'deleted'
            }
        }
        this.file = null
        this.hunk = null
        this.inBinaryPatch = false
    }

    /** Inside a hunk the line counts decide what a line is: `--- x` can be a deleted line */
    private hunkLine (line: string): boolean {
        const { file, hunk } = this
        if (!file || !hunk) {
            return false
        }
        if (line.startsWith('\\')) {
            // "\ No newline at end of file"
            const last = hunk.lines[hunk.lines.length - 1] as DiffLine|undefined
            if (last) {
                last.noNewline = true
            }
            return true
        }
        const text = line.substring(1)
        if (line.startsWith('+') && this.newLeft > 0) {
            this.newLeft--
            file.additions++
            hunk.lines.push({ kind: 'add', text, oldNumber: null, newNumber: this.newNumber++, noNewline: false })
            return true
        }
        if (line.startsWith('-') && this.oldLeft > 0) {
            this.oldLeft--
            file.deletions++
            hunk.lines.push({ kind: 'del', text, oldNumber: this.oldNumber++, newNumber: null, noNewline: false })
            return true
        }
        // Trailing spaces are cut when text is read from the screen, so a blank context line may be empty
        if ((line === '' || line.startsWith(' ')) && this.oldLeft > 0 && this.newLeft > 0) {
            this.oldLeft--
            this.newLeft--
            hunk.lines.push({ kind: 'context', text, oldNumber: this.oldNumber++, newNumber: this.newNumber++, noNewline: false })
            return true
        }
        // The hunk is over, or shorter than its header said
        this.hunk = null
        return false
    }

    private gitHeader (line: string): boolean {
        const match = GIT_HEADER.exec(line)
        if (!match) {
            return false
        }
        const file = this.startFile()
        const paths = gitHeaderPaths(match[1])
        file.oldPath = paths[0]
        file.newPath = paths[1]
        return true
    }

    /** The encoded data of a `GIT binary patch` */
    private binaryData (line: string): boolean {
        if (this.inBinaryPatch && (!line.trim() || /^(literal|delta) \d+$/.test(line) || /^[A-Za-z0-9+/=~`!@#$%^&*(){}<>?;_|-]+$/.test(line))) {
            return true
        }
        this.inBinaryPatch = false
        return false
    }

    private hunkHeader (line: string): boolean {
        const match = HUNK.exec(line) as (string|undefined)[]|null
        if (!match || !this.file) {
            return false
        }
        this.hunk = { header: line, lines: [] }
        this.file.hunks.push(this.hunk)
        this.oldNumber = Number(match[1])
        this.newNumber = Number(match[3])
        // A count left out means one line
        this.oldLeft = Number(match[2] ?? 1)
        this.newLeft = Number(match[4] ?? 1)
        return true
    }

    /** `---` and `+++`; without a `diff --git` line before them they start the file */
    private fileHeader (line: string, index: number): boolean {
        const next = this.lines[index + 1] as string|undefined
        if (!line.startsWith('--- ') || !next?.startsWith('+++ ')) {
            return false
        }
        const file = this.file && !this.file.hunks.length && !this.file.binary ? this.file : this.startFile()
        file.oldPath = diffPath(line.substring(4), 'a/')
        file.newPath = diffPath(next.substring(4).replace(/\r$/, ''), 'b/')
        return true
    }

    private extendedHeader (line: string): boolean {
        const file = this.file
        if (!file || file.hunks.length) {
            return false
        }
        if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') {
            file.binary = true
            file.headers.push(line)
            this.inBinaryPatch = line === 'GIT binary patch'
            return true
        }
        const match = EXTENDED.exec(line)
        if (!match) {
            return false
        }
        file.headers.push(line)
        switch (match[1]) {
            case 'new file mode': file.status = 'added'; file.oldPath = null; break
            case 'deleted file mode': file.status = 'deleted'; file.newPath = null; break
            case 'rename from': file.status = 'renamed'; file.oldPath = match[2]; break
            case 'rename to': file.status = 'renamed'; file.newPath = match[2]; break
            case 'copy from': file.status = 'copied'; file.oldPath = match[2]; break
            case 'copy to': file.status = 'copied'; file.newPath = match[2]; break
        }
        return true
    }
}

export function parseDiff (text: string): ParsedDiff {
    return new DiffParser(text.split('\n')).parse()
}

/** Whether text looks like a unified diff: a `diff --git` line, or `---`/`+++` with a hunk header */
export function looksLikeDiff (lines: string[]): boolean {
    let git = false
    let fileHeader = false
    let hunk = false
    let changes = 0
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (line.startsWith('diff --git ')) {
            git = true
        } else if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
            fileHeader = true
        } else if (HUNK.test(line.substring(0, 300))) {
            hunk = true
        } else if (hunk && (line.startsWith('+') || line.startsWith('-'))) {
            changes++
        } else if (/^Binary files .* differ$/.test(line.substring(0, 1000))) {
            changes++
        }
    }
    return git && (hunk || changes > 0) || fileHeader && hunk && changes > 0
}

// Side by side

export interface SideCell {
    number: number|null
    text: string
    kind: DiffLineKind
    noNewline: boolean
}

export interface SideRow {
    /** A hunk header row spans both columns */
    hunk?: string
    left: SideCell|null
    right: SideCell|null
}

/** Rows for two columns: deletions and additions next to each other, context on both sides */
export function sideBySide (file: DiffFile): SideRow[] {
    const rows: SideRow[] = []
    for (const hunk of file.hunks) {
        rows.push({ hunk: hunk.header, left: null, right: null })
        let i = 0
        while (i < hunk.lines.length) {
            const line = hunk.lines[i]
            if (line.kind === 'context') {
                rows.push({
                    left: { number: line.oldNumber, text: line.text, kind: 'context', noNewline: line.noNewline },
                    right: { number: line.newNumber, text: line.text, kind: 'context', noNewline: line.noNewline },
                })
                i++
                continue
            }
            const deleted: DiffLine[] = []
            const added: DiffLine[] = []
            while (i < hunk.lines.length && hunk.lines[i].kind === 'del') {
                deleted.push(hunk.lines[i++])
            }
            while (i < hunk.lines.length && hunk.lines[i].kind === 'add') {
                added.push(hunk.lines[i++])
            }
            const count = Math.max(deleted.length, added.length)
            for (let k = 0; k < count; k++) {
                const left = deleted[k] as DiffLine|undefined
                const right = added[k] as DiffLine|undefined
                rows.push({
                    left: left ? { number: left.oldNumber, text: left.text, kind: 'del', noNewline: left.noNewline } : null,
                    right: right ? { number: right.newNumber, text: right.text, kind: 'add', noNewline: right.noNewline } : null,
                })
            }
        }
    }
    return rows
}

/** Title of a file: one path, or `old → new` for renames and copies */
export function fileTitle (file: DiffFile): string {
    const oldPath = file.oldPath
    const newPath = file.newPath
    if (oldPath && newPath && oldPath !== newPath) {
        return `${oldPath} → ${newPath}`
    }
    return newPath ?? oldPath ?? '(unknown file)'
}
