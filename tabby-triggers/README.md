# tabby-triggers

Triggers, as in iTerm2: a regular expression on terminal output highlights the text or sends a desktop
notification. Part of Tabby Plus. Works in local shells, SSH, serial and Telnet tabs, and in every pane of a
split tab.

Open **Settings > Triggers**. Three examples are there, switched off: errors (red), warnings (amber) and
`FAILED`/`failed`. Turn one on, or add your own.

## What a trigger is

| Field | Meaning |
|---|---|
| Regular expression | JavaScript syntax, without the slashes; optional "ignore case" |
| Applies to | All terminals, chosen profiles, a profile group (with its subgroups), or profiles whose name or host matches a pattern such as `*.prod.example.com, db-*, !bastion` |
| Highlight | Text and/or background colour from a small palette or `#rrggbb`; the match only, or the whole line |
| Desktop notification | Title and optional text, with the placeholders `{match}`, `{tab}` and `{trigger}` |
| Mark the tab as having activity | The dot on the tab header |
| Play the bell | Off unless you tick it |

The editor has a "Try it" box: type sample output and see what matches, with the colours you picked.

**A trigger cannot type into the terminal or run a program.** iTerm2 offers both; here they are left out
on purpose. What a trigger reacts to is text that the other side chose to print, so "run this when you see
that" hands a remote machine a way to run things on yours.

Nothing ships that reacts to password or passphrase prompts.

## Commands and hotkeys

All three are in the command palette; the hotkeys are unbound by default.

| Hotkey ID | Command |
|---|---|
| `triggers-toggle` | Turn triggers on or off in this terminal (the focused pane; not remembered) |
| `triggers-clear-highlights` | Clear trigger highlights in this terminal |
| `triggers-settings` | Trigger settings |

## How matching works

- Output is never inspected as it streams in. xterm.js reports that it parsed something; a moment later the
  **finished lines** are read back from its buffer as plain text. Escape sequences are gone by then, so they
  can neither split a word nor fake one, and a title or other invisible sequence is not matched.
- A line is finished when the cursor has moved below it. The line the cursor is on, such as a prompt, is not
  examined until then. A line the terminal wrapped is matched as one line.
- Each line is examined once. If a program moves the cursor back up (clearing the screen, redrawing a
  progress display), the visible screen above the cursor is examined again and its highlights are redone,
  but lines above where output had already got to do not notify, ring or mark activity a second time. After
  the screen was erased, lines count as new again.
- Full-screen programs (editors, pagers: the alternate screen) are skipped unless you turn that off, and
  are never highlighted.
- Highlights are xterm decorations bound to markers: they scroll with the text and go when the text leaves
  the scrollback or is erased.

## Limits

The patterns are yours, but the text they run on is not, and JavaScript cannot stop a regular expression
half-way. So the work is bounded in several places:

- **Check on save and on import.** A pattern must compile, must not match empty text, and must not have a
  shape that can take exponential time: a repetition inside a repeated group, as in `(a+)+`; a repeated
  group that can match nothing; repeated alternatives that can start the same way, as in `(a|ab)+`. The
  check is deliberately simple and errs on the side of refusing. `(\w+\.)+` is accepted, because the dot
  cannot be mistaken for the rest; `(\w+\.?)+` is not.
- **Line length.** 2000 characters of each line are examined by default. A pattern with several open-ended
  repetitions that can match the same text, such as `.*error.*`, is slower on long lines: it gets a warning
  and only looks at the first 250 characters (100 with three of them); four or more are refused. A pattern
  with a backreference (`\1`) also only looks at the first 250.
- **Matches per line**: 20 per trigger.
- **Time.** Each match is timed. A trigger that takes more than 20 ms on a line three times, or 200 ms
  once, is switched off until Tabby restarts, and a notice says which one. Settings shows it as "Switched
  off: too slow" with a Resume button.
- **Flooding output.** Work happens in slices of a few milliseconds, off the output path. When more than
  5000 lines are waiting (`yes`, `cat` of a big log), the old ones are skipped and only the newest 200 are
  examined; during a flood only the last screenful is highlighted.
- **Highlights**: 1000 per terminal, oldest dropped first.
- **Notifications**: at most one every 10 seconds per trigger and terminal, and by default only when you
  are not looking at that terminal. The text is plain: control characters and characters that hide or
  reorder text are removed, the match is cut to 120 characters, the title to 80 and the body to 200.
- Matched text is never written to a log.

## Config

Everything is under `triggers` in the config file:

```yaml
triggers:
  enabled: true                  # master switch
  items: [...]                   # the triggers
  skipAlternateScreen: true
  maxLineLength: 2000            # 80..10000
  maxMatchesPerLine: 20          # 1..200
  maxDecorations: 1000           # 0..10000 highlights per terminal
  maxBacklogLines: 5000          # 100..100000
  notifyOnlyWhenUnattended: true
  notifyIntervalSeconds: 10      # 1..3600
  slowMatchMs: 20                # 5..1000
  slowMatchStrikes: 3            # 1..100
  overviewRuler: false           # mark highlighted lines next to the scrollbar
```

Import and export (Settings > Triggers > Options) use a JSON file. An imported file goes through the same
checks as a trigger typed by hand; entries that fail are left out and named, and fields the plugin does
not know are dropped.

## Development

Pure logic is in `src/model` and has no Angular or Electron imports. `src/paneWatcher.ts` is tested against
a real xterm.js terminal, which runs without a DOM.

```
node --import ./scripts/test-register.mjs --test "tabby-triggers/test/*.test.ts"
```
