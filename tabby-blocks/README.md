# tabby-blocks

Command blocks for Tabby Plus: with shell integration marks (OSC 133) the terminal knows where each
command starts and ends. You can jump between commands, copy the output of one command, see exit
statuses and durations in the gutter, and get a notification when a long command finishes in a tab you
are not looking at.

Without the marks the plugin does nothing: prompts are never guessed from the text.

## Turning it on

Nothing is installed for you and no start-up file is touched. Open **Settings > Command blocks**, pick
your shell, press **Copy** and paste the snippet at the end of the shell's start-up file:

| Shell | File | Notes |
|---|---|---|
| bash | `~/.bashrc` | bash 4.4+ for statuses and durations (`PS0`); the bash 3.2 of macOS only gets prompts marked |
| zsh | `~/.zshrc` | after the line that loads the prompt theme |
| fish | `~/.config/fish/config.fish` | fish 4 sends most marks itself; the snippet adds the start of the command line |
| PowerShell 5.1 / 7 | `$PROFILE` | statuses need PSReadLine (on by default) |

The scripts are in [`src/scripts`](src/scripts). They only mark prompts and send the exit status of each
command - the exit status is the only variable data they emit. They evaluate nothing, read no
environment variable except whether `TMUX` is set, load once, only in interactive shells, and keep the
existing `PROMPT_COMMAND`, `precmd`/`preexec` hooks and prompt functions.

- **SSH**: put the snippet into the start-up file on the server. The marks travel with the output, so
  nothing else is needed, also through jump hosts.
- **tmux** does not pass the marks on by default. With `set -g allow-passthrough on` (tmux 3.3+) the
  snippets wrap them for tmux. Then notifications and timing work; jumping and copying do not, because
  tmux draws the screen itself (the same holds for any full-screen program). With several panes the
  marks of all panes arrive in one terminal, so statuses can get mixed up.
- Anything else that sends OSC 133 works without the snippet: fish 4, Powerlevel10k
  (`POWERLEVEL9K_TERM_SHELL_INTEGRATION=true`), oh-my-posh (`shell_integration`), WezTerm's and
  kitty's shell scripts.

The terminal's context menu shows "Shell integration detected" under **Command blocks** once a mark
was seen; the settings page lists all open terminals with that state.

## Actions

In the terminal's context menu under **Command blocks**, in the command palette, and as hotkeys
(unbound by default, see Settings > Hotkeys):

| Hotkey id | Action |
|---|---|
| `blocks-previous-prompt` / `blocks-next-prompt` | Scroll to the previous / next command and select it. "Next" past the last one returns to the bottom |
| `blocks-copy-last-output` | Copy the output of the latest command (also while it runs) |
| `blocks-copy-output` | Copy the output of the selected command, or of the one at the top of the viewport |
| `blocks-copy-command` | Copy that command's command line |
| `blocks-select-block` | Select the text of that block - prompt, command and output - in the terminal |
| `blocks-notify-when-quiet` | Toggle "Notify when this tab goes quiet" (see below) |

Each split pane has its own blocks; the context menu acts on the pane that was clicked, hotkeys on
the focused one.

## What is drawn

- A thin mark at the prompt line: green = succeeded, red = failed, yellow = running, grey = no status.
  The selected block's mark is wider.
- The duration at the right edge of the prompt line for commands that ran at least 5 s.
- Failed commands (optionally all) next to the scrollbar.

These are xterm.js decorations: overlays that take no cell and ignore the mouse, so text does not move
and selection works as before.

## Notifications

When a command ends (`D` mark) after at least 15 s and its tab is not the active one, or the window is
not focused, a desktop notification shows the tab title, the first 80 characters of the command line,
the exit status and the duration, and the tab gets Tabby's activity marker. Clicking the notification
brings up the tab and focuses the pane.

For terminals without shell integration there is **Notify when this tab goes quiet** in the context
menu (terminal and tab header): once output has been seen, it tells you once when no output came for
10 s, then turns itself off. It sits next to Tabby's own "Notify when done" (local shells: the
foreground process exited) and "Notify on activity" (the next output), which are not duplicated.

## Settings (`blocks` in the config)

| Key | Default | |
|---|---|---|
| `gutterMarks` | `true` | mark at the prompt line |
| `rulerMarks` | `failures` | marks next to the scrollbar: `off`, `failures`, `all` |
| `showDuration` | `true` | duration on the prompt line |
| `durationThreshold` | `5` | seconds a command must have run for its duration to be shown |
| `maxBlocks` | `200` | blocks remembered per terminal (10-1000) |
| `notify` | `all` | `off`, `failures`, `all` |
| `notifyThreshold` | `15` | seconds |
| `notifyIncludeCommand` | `true` | quote the command line in the notification |
| `quietSeconds` | `10` | "goes quiet" time |

## Security notes

- Marks and everything else in the output are untrusted. A mark can only start, time and end a block;
  the exit status must be a plain integer; nothing from the terminal is typed back, used in a path or
  rendered as HTML. Text for notifications is stripped of escape sequences, control and
  bidi-override characters and cut to 80 characters.
- A program can fake marks and so fake a "command finished" notification - like it can already send
  one with OSC 9. It can do so at most once per `notifyThreshold` seconds per terminal.
- Command lines are kept in memory only, for the blocks still in the scrollback. They are never
  logged and never written to the config. Turn `notifyIncludeCommand` off if command lines may
  contain secrets: the operating system may keep notifications in its history.
- The quiet watch only records when output arrived, not the output.

## Limitations

- The command line is read from the screen between the `B` and `C` marks: a right-hand prompt on the
  same line ends up in it, continuation prompts (`> `) too. It is kept and copied as one line; a
  command typed on several lines is joined with spaces. What a shell reports itself (`cmdline_url`)
  is never copied - a program could send it to put something else on the clipboard than what is
  shown. It is only used, cleaned, in the notification when nothing could be read from the screen.
- After the window is resized, text that reflowed may be cut a few cells off at the ends of a block.
- PowerShell: a failing cmdlet is reported with the last native exit code, or 1; the original prompt
  function sees `$?` as true.
- A nested shell or an SSH session with its own integration ends the outer command's block without a
  status; no notification is sent for the outer command.
- Clearing the scrollback removes the blocks that were in it.

## Tests

    node --import ./scripts/test-register.mjs --test "tabby-blocks/test/*.test.ts"

`tracker.test.ts` runs the tracker against the real xterm.js from `tabby-terminal/node_modules`.
