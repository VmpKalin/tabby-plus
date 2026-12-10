/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'

import { SftpPlusCommandProvider } from './commands'
import { SftpPlusConfigProvider, SftpPlusHotkeyProvider } from './config'
import { SftpPlusChmodModalComponent } from './components/chmodModal.component'
import { SftpPlusConflictModalComponent } from './components/conflictModal.component'
import { SftpPlusDeleteModalComponent } from './components/deleteModal.component'
import { SftpPlusPaneComponent } from './components/pane.component'
import { SftpPlusQueueComponent } from './components/queue.component'
import { SftpPlusTabComponent } from './components/sftpPlusTab.component'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SftpPlusConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: SftpPlusHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: SftpPlusCommandProvider, multi: true },
    ],
    declarations: [
        SftpPlusChmodModalComponent,
        SftpPlusConflictModalComponent,
        SftpPlusDeleteModalComponent,
        SftpPlusPaneComponent,
        SftpPlusQueueComponent,
        SftpPlusTabComponent,
    ],
})
export default class SftpPlusModule { }

export { SftpPlusTabComponent }
export { SftpPlusCommandProvider }
