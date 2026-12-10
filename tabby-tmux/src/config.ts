import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class TmuxConfigProvider extends ConfigProvider {
    defaults = {
        hotkeys: {
            'tmux-sessions': [],
        },
    }

    platformDefaults = { }
}
