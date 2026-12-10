import { NgModule } from '@angular/core'
import TabbyCoreModule, { CommandProvider, ConfigProvider, HotkeyProvider } from 'tabby-core'

import { SidebarCommandProvider } from './commands'
import { SidebarConfigProvider } from './config'
import { SidebarHotkeyProvider } from './hotkeys'
import { SidebarService } from './sidebar.service'

import './sidebar.scss'

/** @hidden */
@NgModule({
    imports: [TabbyCoreModule],
    providers: [
        { provide: ConfigProvider, useClass: SidebarConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: SidebarHotkeyProvider, multi: true },
        { provide: CommandProvider, useExisting: SidebarCommandProvider, multi: true },
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class SidebarModule {
    constructor (sidebar: SidebarService) {
        sidebar.start()
    }
}

export { SidebarService }
