import { NgModule } from '@angular/core'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'

import { ImportCommandProvider } from './commands'
import { ImportConfigProvider } from './config'
import { ImportHotkeyProvider } from './hotkeys'

/** @hidden */
@NgModule({
    imports: [TabbyCoreModule],
    providers: [
        { provide: ConfigProvider, useClass: ImportConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: ImportHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: ImportCommandProvider, multi: true },
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class ImportModule { }

export { ExternalTerminalsService, ExternalTerminal } from './services/externalTerminals.service'
