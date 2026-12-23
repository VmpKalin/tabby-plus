import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class BlocksConfigProvider extends ConfigProvider {
    defaults = {
        blocks: {
            // Load the zsh snippet by itself in local terminals, without touching ~/.zshrc
            autoIntegration: true,
            // A tinted bar over each command line, with a line above it
            commandBars: true,
            // Where no marks arrive (servers, other shells): take the line on which Enter was pressed
            // for a command line if it looks like one. Only used for the bar.
            guessCommands: true,
            // Colour levels, times, JSON, addresses and numbers in output the program left uncoloured
            highlightOutput: true,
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
            // A coloured band along the output of commands whose output type is known
            outputBands: true,
            // A label (MD, JSON, DIFF, HTTP, LOG, TABLE, ERR) on the prompt line; a click opens the viewer
            outputLabels: true,
            // Off: only the command line decides the type (`git diff`, `jq`, `kubectl get`, ...)
            detectByContent: true,
            // Types that may be shown
            outputTypes: {
                markdown: true,
                json: true,
                diff: true,
                table: true,
                http: true,
                log: true,
                error: true,
            },
        },
        hotkeys: {
            'blocks-previous-prompt': [],
            'blocks-next-prompt': [],
            'blocks-copy-last-output': [],
            'blocks-copy-output': [],
            'blocks-copy-command': [],
            'blocks-select-block': [],
            'blocks-notify-when-quiet': [],
            'blocks-open-rendered': [],
            'blocks-toggle-colours': [],
        },
    }

    platformDefaults = { }
}
