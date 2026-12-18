import { Component, ElementRef, HostListener, Injector, ViewChild } from '@angular/core'
import { BaseTabComponent, NotificationsService, PartialProfile, PlatformService, Profile, ProfilesService, TranslateService } from 'tabby-core'
import { ElectronHostWindow, ElectronService } from 'tabby-electron'

import { HostFileSource, HostRow, isHostFileProfile, matchesFilter } from '../model/profiles'
import { ReachabilityTarget, probeAll } from '../model/reachability'
import { HostFilesService, HostSection } from '../services/hostFiles.service'

/** Rows put on the page per file until "show all": the filter is the way through long lists */
const ROW_LIMIT = 300
const REFRESH_INTERVAL = 2000
/** Combinations with Ctrl/⌘ that belong to the text field */
const EDITING_KEYS = /^([acvxyz]|Arrow.*|Home|End|Backspace|Delete|Control|Meta|Shift|Alt)$/i

type Reachability = 'checking'|'down'|'indirect'|number

/** Without the suffix the ~/.ssh/config importer adds: the panel already says where a server is from */
function plainName (name: string): string {
    return name.replace(/ \(\.ssh\/config\)$/, '')
}

interface RowView {
    row: HostRow
    name: string
    address: string
    jump: string
    /** Everything in full: the columns cut long names */
    tooltip: string
    /** Set on the first row of each inventory group */
    heading: string
}

interface SectionView {
    section: HostSection
    rows: RowView[]
    matches: number
    total: number
}

/**
 * The servers of ~/.ssh/config and of every host file the user added; a click opens an SSH tab.
 * @hidden
 */
@Component({
    selector: 'servers-tab',
    templateUrl: './serversTab.component.pug',
    styleUrls: ['./serversTab.component.scss'],
})
export class ServersTabComponent extends BaseTabComponent {
    @ViewChild('filterInput') filterInput?: ElementRef<HTMLInputElement>

    filter = ''
    loaded = false
    views: SectionView[] = []
    suggestions: string[] = []
    /** Id of the selected profile, for the keyboard */
    selected: string|null = null
    collapsed = new Set<string>()
    unlimited = new Set<string>()
    /** Section whose defaults are being edited, with the values in the form */
    editing: HostFileSource|null = null
    jumpChoices: { id: string, label: string }[] = []
    reachability = new Map<string, Reachability>()
    checking = false

    private sections: HostSection[] = []
    private timer: any = null
    private panelClosed = false

    constructor (
        injector: Injector,
        private host: ElementRef<HTMLElement>,
        private files: HostFilesService,
        private profiles: ProfilesService,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private electron: ElectronService,
        private hostWindow: ElectronHostWindow,
    ) {
        super(injector)
        this.icon = 'fas fa-server'
        this.setTitle(this.translate.instant('Servers'))
        this.subscribeUntilDestroyed(this.focused$, () => {
            this.refresh()
            this.focusFilter()
            // Files get edited while the panel is open; hidden, it has nothing to show
            clearInterval(this.timer)
            this.timer = setInterval(() => this.refresh(), REFRESH_INTERVAL)
        })
        this.subscribeUntilDestroyed(this.blurred$, () => clearInterval(this.timer))
    }

    ngOnInit (): void {
        this.refresh()
    }

    ngAfterViewInit (): void {
        this.focusFilter()
    }

    ngOnDestroy (): void {
        this.panelClosed = true
        clearInterval(this.timer)
        super.ngOnDestroy()
    }

    async refresh (): Promise<void> {
        try {
            const sections = await this.files.getSections()
            const changed = !this.loaded || sections.length !== this.sections.length || sections.some((x, i) => x !== this.sections[i])
            if (changed) {
                this.sections = sections
                this.suggestions = await this.files.suggestions()
                this.loaded = true
                this.rebuild()
            }
        } catch (error) {
            console.error('Could not read the host files:', error)
            this.loaded = true
        }
    }

    rebuild (): void {
        const filter = this.filter.trim()
        this.views = this.sections.map(section => {
            const matching = filter ? section.rows.filter(x => matchesFilter(x, filter)) : section.rows
            const grouped = this.byGroup(matching)
            const limit = this.unlimited.has(section.id) ? Infinity : ROW_LIMIT
            let lastGroup = ''
            return {
                section,
                matches: matching.length,
                total: section.rows.length,
                rows: grouped.slice(0, limit).map(row => {
                    const group = row.groups[0] ?? ''
                    const heading = group === lastGroup ? '' : group
                    lastGroup = group
                    return this.view(row, heading)
                }),
            }
        })
        const visible = this.visibleRows()
        if (!visible.some(x => x.row.profile.id === this.selected)) {
            this.selected = filter && visible.length ? visible[0].row.profile.id : null
        }
    }

    isCollapsed (view: SectionView): boolean {
        // While searching, matches must not hide in a folded section
        return this.collapsed.has(view.section.id) && !this.filter.trim()
    }

    toggleSection (view: SectionView): void {
        if (!this.collapsed.delete(view.section.id)) {
            this.collapsed.add(view.section.id)
        }
    }

    showAll (view: SectionView): void {
        this.unlimited.add(view.section.id)
        this.rebuild()
    }

    onKey (event: KeyboardEvent): void {
        if ((event.ctrlKey || event.metaKey) && (event.shiftKey || !EDITING_KEYS.test(event.key))) {
            // Hotkeys are ignored while a text field has the focus, and here it has it all the time
            this.filterInput?.nativeElement.blur()
            setTimeout(() => {
                if (this.hasFocus && document.activeElement === document.body) {
                    this.focusFilter()
                }
            }, 300)
            return
        }
        const visible = this.visibleRows()
        const index = visible.findIndex(x => x.row.profile.id === this.selected)
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const next = event.key === 'ArrowDown' ? Math.min(index + 1, visible.length - 1) : Math.max(index - 1, 0)
            this.selected = visible[next]?.row.profile.id ?? null
            event.preventDefault()
            setTimeout(() => this.host.nativeElement.querySelector('.server.selected')?.scrollIntoView({ block: 'nearest' }))
        } else if (event.key === 'Enter' && index !== -1) {
            event.preventDefault()
            this.connect(visible[index].row)
        } else if (event.key === 'Escape' && this.filter) {
            this.filter = ''
            this.rebuild()
        }
    }

    async connect (row: HostRow): Promise<void> {
        // Same shape as the profile list hands out, so recent profiles and tab recovery treat it alike
        await this.profiles.launchProfile({ ...row.profile, name: plainName(row.profile.name), isBuiltin: true } as PartialProfile<Profile>)
    }

    async addFile (): Promise<void> {
        const result = await this.electron.dialog.showOpenDialog(this.hostWindow.getWindow(), {
            title: this.translate.instant('Add a host file'),
            buttonLabel: this.translate.instant('Add'),
            // ~/.ssh and inventories in dot folders
            properties: ['openFile', 'multiSelections', 'showHiddenFiles', 'treatPackageAsDirectory'],
        })
        if (!result.canceled) {
            await this.addPaths(result.filePaths)
        }
    }

    async addPaths (paths: string[]): Promise<void> {
        for (const path of paths) {
            if (!await this.files.add(path)) {
                this.notifications.info(this.translate.instant('This file is already in the list'), path)
            }
        }
        await this.refresh()
    }

    @HostListener('dragover', ['$event'])
    onDragOver (event: DragEvent): void {
        if (event.dataTransfer?.types.includes('Files')) {
            event.preventDefault()
        }
    }

    @HostListener('drop', ['$event'])
    async onDrop (event: DragEvent): Promise<void> {
        const dropped = Array.from(event.dataTransfer?.files ?? [])
        if (!dropped.length) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        const { webUtils } = require('electron') // eslint-disable-line @typescript-eslint/no-var-requires
        await this.addPaths(dropped.map(x => webUtils.getPathForFile(x)).filter(x => x))
    }

    async removeFile (section: HostSection): Promise<void> {
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Remove "{name}" from the list?', { name: section.label }),
            detail: this.translate.instant('The file itself is not touched.'),
            buttons: [this.translate.instant('Remove'), this.translate.instant('Cancel')],
            defaultId: 0,
            cancelId: 1,
        })
        if (result.response === 0) {
            await this.files.remove(section.id)
            await this.refresh()
        }
    }

    openFile (section: HostSection): void {
        this.platform.showItemInFolder(section.path)
    }

    async toggleSettings (section: HostSection): Promise<void> {
        if (this.editing?.id === section.id) {
            this.editing = null
            return
        }
        // Servers of other host files are left out: two files could then jump through each other
        this.jumpChoices = (await this.profiles.getProfiles())
            .filter(x => x.type === 'ssh' && x.id && !x.isTemplate && (!isHostFileProfile(x.id) || section.rows.some(row => row.profile.id === x.id)))
            .map(x => ({ id: x.id!, label: `${x.name} – ${this.profiles.getDescription(x) ?? ''}` }))
        this.editing = { ...section.source! }
    }

    async saveSettings (): Promise<void> {
        const form = this.editing!
        const text = (value?: string|null) => value?.trim() ? value.trim() : null
        const port = Number(form.port)
        await this.files.update({
            id: form.id,
            path: form.path,
            user: text(form.user),
            port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null,
            privateKey: text(form.privateKey),
            jumpHost: form.jumpHost ?? null,
        })
        this.editing = null
        this.reachability.clear()
        await this.refresh()
    }

    /** Asks every server on screen for a TCP connection to its SSH port */
    async checkReachability (): Promise<void> {
        if (this.checking) {
            return
        }
        this.checking = true
        this.reachability.clear()
        const targets: ReachabilityTarget[] = []
        for (const { row } of this.visibleRows()) {
            const { options } = this.profiles.getConfigProxyForProfile<any>(row.profile as any)
            if (options.jumpHost || options.proxyCommand || options.socksProxyHost || options.httpProxyHost) {
                this.reachability.set(row.profile.id, 'indirect')
            } else {
                this.reachability.set(row.profile.id, 'checking')
                targets.push({ id: row.profile.id, host: options.host, port: options.port })
            }
        }
        try {
            await probeAll(targets, (id, latency) => this.reachability.set(id, latency ?? 'down'), { cancelled: () => this.panelClosed })
        } finally {
            this.checking = false
        }
    }

    reachabilityClass (id: string): string {
        const value = this.reachability.get(id)
        return typeof value === 'number' ? 'up' : value ?? 'unknown'
    }

    reachabilityText (id: string): string {
        const value = this.reachability.get(id)
        switch (value) {
            case undefined: return ''
            case 'checking': return '…'
            case 'down': return this.translate.instant('no answer')
            case 'indirect': return this.translate.instant('via jump host')
            default: return this.translate.instant('{ms} ms', { ms: value })
        }
    }

    errorText (section: HostSection): string {
        switch (section.error) {
            case 'missing': return this.translate.instant('The file does not exist')
            case 'too-large': return this.translate.instant('The file is too large for a host file')
            default: return this.translate.instant('The file could not be read')
        }
    }

    trackSection (_: number, view: SectionView): string {
        return view.section.id
    }

    trackRow (_: number, view: RowView): string {
        return view.row.profile.id
    }

    private visibleRows (): RowView[] {
        return this.views.filter(x => !this.isCollapsed(x)).flatMap(x => x.rows)
    }

    /** Servers without a group first, then group by group in the order of the file */
    private byGroup (rows: HostRow[]): HostRow[] {
        const groups = new Map<string, HostRow[]>([['', []]])
        for (const row of rows) {
            const group = row.groups[0] ?? ''
            const list = groups.get(group)
            if (list) {
                list.push(row)
            } else {
                groups.set(group, [row])
            }
        }
        return [...groups.values()].flat()
    }

    private view (row: HostRow, heading: string): RowView {
        const { options } = this.profiles.getConfigProxyForProfile<any>(row.profile as any)
        const host = String(options.host)
        const jump = options.jumpHost ? this.jumpName(options.jumpHost) : ''
        const name = plainName(row.profile.name)
        const address = `${options.user ? options.user + '@' : ''}${host.includes(':') ? `[${host}]` : host}${options.port === 22 ? '' : `:${options.port}`}`
        const via = jump ? this.translate.instant('through {host}', { host: jump }) : ''
        return {
            row,
            heading,
            name,
            address,
            jump,
            tooltip: [name, ...row.aliases, address, via].filter(x => x).join('\n'),
        }
    }

    private jumpName (id: string): string {
        for (const section of this.sections) {
            const profile = section.rows.find(x => x.profile.id === id)?.profile ?? section.hidden.find(x => x.id === id)
            if (profile) {
                return profile.name.replace(/ \((\.ssh\/config|jump)\)$/, '')
            }
        }
        return this.profileName(id) ?? this.translate.instant('jump host')
    }

    private profileName (id: string): string|undefined {
        return this.config.store.profiles.find((x: PartialProfile<Profile>) => x.id === id)?.name
    }

    private focusFilter (): void {
        setTimeout(() => this.filterInput?.nativeElement.focus())
    }
}
