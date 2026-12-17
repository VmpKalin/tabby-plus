/* eslint-disable @typescript-eslint/no-extraneous-class */
import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'
import { SSHProfileImporter } from 'tabby-ssh'

import { HostsCommandProvider } from './commands'
import { ServersTabComponent } from './components/serversTab.component'
import { HostsConfigProvider } from './config'
import { HostsHotkeyProvider } from './hotkeys'
import { HostFilesImporter } from './importer'

/** @hidden */
@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TabbyCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: HostsConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: HostsHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: HostsCommandProvider, multi: true },
        { provide: SSHProfileImporter, useExisting: HostFilesImporter, multi: true },
    ],
    declarations: [
        ServersTabComponent,
    ],
})
export default class HostsModule { }

export { HostFilesService } from './services/hostFiles.service'
export { ServersTabComponent }
