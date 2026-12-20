import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class SessionLogConfigProvider extends ConfigProvider {
    defaults = {
        sessionLog: {
            // Empty: "session-logs" next to Tabby's config file
            directory: '',
            // 'text' or 'cast'
            format: 'text',
            fileNameTemplate: '{profile}_{date}_{time}',
            timestamps: false,
            pauseInAlternateScreen: true,
            redact: true,
            redactLineAfterPrompt: false,
            maxFileSizeMB: 50,
            // 0: no limit, nothing is ever deleted
            maxTotalSizeMB: 0,
            // 0: keep forever
            retentionDays: 0,
            // { type: 'profile'|'group'|'name'|'host', value } - empty: nothing is recorded unasked
            // A rule only acts once it was confirmed on this computer (kept outside the config)
            autoRecord: [],
        },
        hotkeys: {
            'session-log-toggle': [],
            'session-log-record-text': [],
            'session-log-record-cast': [],
            'session-log-open-current': [],
            'session-log-reveal-folder': [],
            'session-log-save-scrollback': [],
        },
    }

    platformDefaults = { }
}
