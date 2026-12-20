import { ConfigProvider } from 'tabby-core'

import { DEFAULT_ENVIRONMENTS } from './model/environments'
import { DEFAULT_DANGEROUS_PATTERNS } from './model/patterns'

/** @hidden */
export class EnvironmentsConfigProvider extends ConfigProvider {
    defaults = {
        environments: {
            // Environment[]
            items: DEFAULT_ENVIRONMENTS,
            // EnvironmentRule[]: nothing is assigned until the user adds rules
            rules: [],
            // Regular expressions, one command line each, case-insensitive
            dangerousPatterns: DEFAULT_DANGEROUS_PATTERNS,
            showBadge: true,
            badgePosition: 'top-right',
            colorTabs: true,
        },
        hotkeys: {
            'environments-set': [],
        },
    }

    platformDefaults = { }
}
