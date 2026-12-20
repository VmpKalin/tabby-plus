import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class BlocksConfigProvider extends ConfigProvider {
    defaults = {
        blocks: {
            // A thin mark at the prompt line of each command, coloured by its exit status
            gutterMarks: true,
            // Marks in the scrollbar area: off, failures or all
            rulerMarks: 'failures',
            // Show how long a command took at the right edge of its prompt line...
            showDuration: true,
            // ...if it ran for at least this many seconds
            durationThreshold: 5,
            // Blocks remembered per terminal (at most 1000). Each one costs a little time on every
            // line of output once the scrollback is full, so more is not better
            maxBlocks: 200,
            // Desktop notification when a command ends in a tab that isn't being looked at: off, failures or all
            notify: 'all',
            // Only for commands that ran for at least this many seconds
            notifyThreshold: 15,
            // Off: the notification doesn't quote the command line
            notifyIncludeCommand: true,
            // "Notify when this tab goes quiet": seconds without output
            quietSeconds: 10,
        },
        hotkeys: {
            'blocks-previous-prompt': [],
            'blocks-next-prompt': [],
            'blocks-copy-last-output': [],
            'blocks-copy-output': [],
            'blocks-copy-command': [],
            'blocks-select-block': [],
            'blocks-notify-when-quiet': [],
        },
    }

    platformDefaults = { }
}
