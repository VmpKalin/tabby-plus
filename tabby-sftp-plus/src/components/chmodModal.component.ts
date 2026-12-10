import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { FileEntry, formatMode, modeToOctal, parseOctal } from '../listing'

export interface ChmodResult {
    mode: number
    recursive: boolean
}

interface PermissionBit {
    mask: number
    label: string
}

/** @hidden */
@Component({
    templateUrl: './chmodModal.component.pug',
})
export class SftpPlusChmodModalComponent {
    @Input() entries: FileEntry[] = []
    mode = 0o644
    octal = '644'
    recursive = false
    rows: { label: string, bits: PermissionBit[] }[] = [
        { label: 'Owner', bits: [{ mask: 0o400, label: 'Read' }, { mask: 0o200, label: 'Write' }, { mask: 0o100, label: 'Execute' }] },
        { label: 'Group', bits: [{ mask: 0o040, label: 'Read' }, { mask: 0o020, label: 'Write' }, { mask: 0o010, label: 'Execute' }] },
        { label: 'Others', bits: [{ mask: 0o004, label: 'Read' }, { mask: 0o002, label: 'Write' }, { mask: 0o001, label: 'Execute' }] },
    ]

    special: PermissionBit[] = [{ mask: 0o4000, label: 'Set UID' }, { mask: 0o2000, label: 'Set GID' }, { mask: 0o1000, label: 'Sticky' }]

    constructor (private modalInstance: NgbActiveModal) { }

    ngOnInit (): void {
        if (this.entries.length) {
            this.mode = this.entries[0].mode & 0o7777
            this.octal = modeToOctal(this.mode)
        }
    }

    get title (): string {
        return this.entries.length === 1 ? this.entries[0].name : ''
    }

    get hasDirectory (): boolean {
        return this.entries.some(x => x.isDirectory && !x.isSymlink)
    }

    get octalValid (): boolean {
        return parseOctal(this.octal) !== null
    }

    get preview (): string {
        return formatMode(this.mode, false, false).substring(1) || '---------'
    }

    isSet (mask: number): boolean {
        return (this.mode & mask) !== 0
    }

    toggle (mask: number): void {
        this.mode ^= mask
        this.octal = modeToOctal(this.mode)
    }

    onOctalChange (): void {
        const parsed = parseOctal(this.octal)
        if (parsed !== null) {
            this.mode = parsed
        }
    }

    ok (): void {
        if (!this.octalValid) {
            return
        }
        const result: ChmodResult = { mode: this.mode, recursive: this.recursive && this.hasDirectory }
        this.modalInstance.close(result)
    }

    cancel (): void {
        this.modalInstance.dismiss()
    }
}
