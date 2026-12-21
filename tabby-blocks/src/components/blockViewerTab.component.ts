import { Component, Injector } from '@angular/core'
import { BaseTabComponent, NotificationsService, PlatformService } from 'tabby-core'

import { LABELLED_TYPES, OutputType, TYPE_COLORS, TYPE_NAMES, viewerTitle } from '../model/classify'
import { plainText } from '../model/format'
import { BlockSnapshot, SNAPSHOT_CHARS, SNAPSHOT_LINES } from '../tracker'

/**
 * Shows a snapshot of one block's output, rendered by type. It is given the text once and never
 * reads the terminal. Not restored after a restart: the snapshot lives in memory only.
 * @hidden
 */
@Component({
    selector: 'blocks-viewer-tab',
    templateUrl: './blockViewerTab.component.pug',
    styleUrls: ['./blockViewerTab.component.scss'],
})
export class BlockViewerTabComponent extends BaseTabComponent {
    snapshot: BlockSnapshot|null = null
    /** What the output is shown as; the user can change it */
    type: OutputType = 'plain'
    types = LABELLED_TYPES.filter(x => x !== 'error')
    names = TYPE_NAMES
    colors = TYPE_COLORS
    command = ''
    limits = `${SNAPSHOT_LINES.toLocaleString('en-US')} lines / ${SNAPSHOT_CHARS / 1024 / 1024} MB`

    constructor (
        injector: Injector,
        private platform: PlatformService,
        private notifications: NotificationsService,
    ) {
        super(injector)
        this.icon = 'fas fa-eye'
        this.setTitle('Output')
    }

    /** Replaces what is shown with another snapshot */
    show (snapshot: BlockSnapshot): void {
        this.snapshot = snapshot
        this.command = plainText(snapshot.command, 200)
        this.setType(snapshot.type)
    }

    get detected (): OutputType {
        return this.snapshot?.type ?? 'plain'
    }

    get timeTaken (): string {
        return this.snapshot ? new Date(this.snapshot.takenAt).toLocaleTimeString() : ''
    }

    /**
     * The title never quotes the command or the output: tab titles are written to disk with the
     * recovery data and with saved workspaces, and a command line may hold a password.
     */
    setType (type: OutputType): void {
        this.type = type
        this.setTitle(viewerTitle(type))
    }

    copy (): void {
        if (!this.snapshot) {
            return
        }
        this.platform.setClipboard({ text: this.snapshot.text })
        this.notifications.notice(this.snapshot.truncated ? 'Copied (the snapshot is cut off)' : 'Copied')
    }
}
