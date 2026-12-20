import { ConfigProvider } from 'tabby-core'

import { exampleTriggers } from './model/trigger'

/** @hidden */
export class TriggersConfigProvider extends ConfigProvider {
    defaults = {
        triggers: {
            enabled: true,
            // Examples, each switched off until the user turns it on
            items: exampleTriggers(),
            skipAlternateScreen: true,
            maxLineLength: 2000,
            maxMatchesPerLine: 20,
            maxDecorations: 1000,
            maxBacklogLines: 5000,
            notifyOnlyWhenUnattended: true,
            notifyIntervalSeconds: 10,
            slowMatchMs: 20,
            slowMatchStrikes: 3,
            overviewRuler: false,
        },
        hotkeys: {
            'triggers-toggle': [],
            'triggers-clear-highlights': [],
            'triggers-settings': [],
        },
    }
}
