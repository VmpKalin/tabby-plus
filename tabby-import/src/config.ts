import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class ImportConfigProvider extends ConfigProvider {
    defaults = {
        import: {
            // Print what the other terminal has on screen into the imported tab (macOS Terminal)
            scrollback: true,
            scrollbackLines: 5000,
        },
        hotkeys: {
            'import-terminal': [],
        },
    }

    platformDefaults = {}
}
