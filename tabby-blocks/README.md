# tabby-blocks

Command blocks for Tabby Plus: with shell integration marks (OSC 133) the terminal knows where each
command starts and ends. You can jump between commands, copy the output of one command, see exit
statuses and durations in the gutter, see what kind of output each command printed and where it starts
and ends, open that output rendered next to the terminal, and get a notification when a long command
finishes in a tab you are not looking at.

Each command line gets a tinted bar with a line above it, red if the command failed. Where no marks
arrive, the line on which you press Enter gets the bar if it looks like a prompt with a command.
Everything else needs the marks and is never guessed.

## Colours for plain output

Levels, times, JSON, addresses, statuses and numbers are coloured where the program chose no colour
itself, with the colours of your scheme. Only the rows on screen are looked at and the text is not
changed. Switch it with **Colour plain output** in the context menu, its hotkey, or the settings.

## Turning it on

**Local zsh terminals need nothing**: new tabs load the snippet by themselves. `ZDOTDIR` points zsh to a
`.zshenv` in the `shell-integration` folder next to Tabby's config; it restores your `ZDOTDIR`, runs your
own start-up files as usual and adds the hooks at the first prompt. Not with `zsh -f`. The toggle is
"Turn on in local zsh terminals".

For other shells and servers, no start-up file is touched for you. Open **Settings > Command blocks**, pick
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
| `blocks-open-rendered` | Open the output rendered in a pane to the right (see "Open rendered") |
| `blocks-notify-when-quiet` | Toggle "Notify when this tab goes quiet" (see below) |

Each split pane has its own blocks; the context menu acts on the pane that was clicked, hotkeys on
the focused one.

## What is drawn

- A thin mark at the prompt line: green = succeeded, red = failed, yellow = running, grey = no status.
  The selected block's mark is wider.
- The duration at the right edge of the prompt line for commands that ran at least 5 s.
- Failed commands (optionally all) next to the scrollbar.

- For output of a known type: a thin band in the type's colour along the whole output, and a label
  left of the duration. Click the label to open the output rendered.

All of these are overlays that take no cell, so text does not move. Only the label takes the mouse;
selection works through the rest. Nothing is drawn on the alternate screen.

### Output types

| Label | Known from the command line, for example | Known from the output |
|---|---|---|
| `MD` | `cat README.md` | headings or code fences plus at least two other kinds of markup |
| `JSON` | `jq` (not `-r`), `kubectl ... -o json`, `docker inspect`, `gh api` | an object or array that parses, or JSON lines |
| `DIFF` | `git diff`, `git show`, `git log -p`, `diff -u` | `diff --git`, or `---`/`+++` with hunks |
| `TABLE` | `kubectl get`, `docker ps`, `psql -c`, `mysql -e`, `cat x.csv`, `cat x.tsv` | box-drawn or pipe-separated tables; aligned columns under a header, with numbers in most rows (`ps aux`, `df -h`) |
| `HTTP` | `curl -i`/`-v`, HTTPie, `xh`, `wget -S` | a status line followed by a header |
| `LOG` | `journalctl`, `kubectl logs`, `docker logs`, `tail -f app.log` | timestamps or levels in at least 60% of the lines |
| `ERR` | - | the command failed, no other type fits, and the output reads like an error or stack trace |

The command's hint must be confirmed by the output (`git diff --stat` gets no label). `ls -l`,
`git status`, `top` and successful compiler output stay without a label; so does `glow`, which prints
rendered text. Only the first 200 lines / 64 KB are looked at, once when the command ends; a running
command is looked at when its output passes 20, 60 and 200 rows.

## Open rendered

Opens a pane to the right of the terminal, in the same tab, with the output of the clicked label, or of
the selected command, else the latest one (scrolled up: the one at the top of the viewport). The next
"Open rendered" of that terminal reuses the pane; close it with the usual close-pane key. It shows a
snapshot of at most 50,000 rows / 2 MB, says so when something was cut, and never reads the terminal
again. It is not restored after a restart.

The buttons at the top show the output as another type, as plain text, or copy it.

- **Markdown**: rendered. Raw HTML is shown as text, images as their description and address, http and
  https links open in the browser, other links do nothing; the tooltip of a link is its real address. At most
  512 KB and 50,000 elements.
- **JSON**: a tree with expand/collapse all, sorted keys, copy path and value. JSON lines are a list of
  trees. Invalid JSON is shown as text with the position of the error.
- **Diff**: side by side or unified, files can be folded.
- **Table**: `|`-separated, box-drawn, space-aligned and CSV. A TSV file is read by its aligned columns,
  because the terminal keeps no tabs: it is a table only while the values fit the tab stops. Click a header to sort (sizes,
  percentages and ages by value), filter rows.
- **HTTP**: status, headers, and the body as JSON, Markdown or text - never as a web page. After
  redirects the last response is open; click a status line to open another one.
- **Log**: coloured by level, filter by level and text.
- **Plain text**: with error lines marked if the command failed.

About 2,000 rows are put on the page at a time ("Show more" adds as many), fewer for wide tables;
tables show at most 200 columns.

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
| `outputBands` | `true` | band along the output |
| `outputLabels` | `true` | type label on the prompt line |
| `detectByContent` | `true` | off: only the command line decides, and there is no `ERR` |
| `outputTypes` | all `true` | `markdown`, `json`, `diff`, `table`, `http`, `log`, `error` |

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
- Rendered output is text bindings everywhere except Markdown. That goes through three layers: marked
  with raw HTML escaped and only http/https links; an allow-list of elements and attributes on an inert
  document; Angular's sanitiser. Nothing is loaded from the network. marked is slow on text made to be
  slow, so a paragraph with very many `*`, `_`, `~` or `[` is shown as it is, and inline parsing stops
  after a second.
- The viewer's tab title is only "Output" and the type: tab titles are saved with the window's state and
  in workspaces, command lines must not be.
- The quiet watch only records when output arrived, not the output.

## Limitations

- The command line is read from the screen between the `B` and `C` marks: a right-hand prompt on the
  same line ends up in it, continuation prompts (`> `) too. It is kept and copied as one line; a
  command typed on several lines is joined with spaces. What a shell reports itself (`cmdline_url`)
  is never copied - a program could send it to put something else on the clipboard than what is
  shown. It is only used, cleaned, in the notification when nothing could be read from the screen.
- After the terminal is resized a block ends at the next prompt line. If a command line itself wraps
  differently than before, the start of its output can be a row off.
- Commands joined with `;`, `&&` or `||` give no hint; only the output decides.
- The label covers the end of a command line that fills the whole row, like the duration does.
- JSON numbers with more than about 16 digits lose precision in the tree; "Copy" gives the text as it was.
- PowerShell: a failing cmdlet is reported with the last native exit code, or 1; the original prompt
  function sees `$?` as true.
- A nested shell or an SSH session with its own integration ends the outer command's block without a
  status; no notification is sent for the outer command.
- Clearing the scrollback removes the blocks that were in it.

## Tests

    node --import ./scripts/test-register.mjs --test "tabby-blocks/test/*.test.ts"

`tracker.test.ts` runs the tracker against the real xterm.js from `tabby-terminal/node_modules`,
`markdown.test.ts` the sanitiser on parse5's tree.
