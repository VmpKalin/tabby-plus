import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class ImportConfigProvider extends ConfigProvider {
    defaults = {
        hotkeys: {
            'import-terminal': [],
        },
    }

    platformDefaults = {}
}
