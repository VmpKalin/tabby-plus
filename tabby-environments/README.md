# tabby-environments

Marks terminals as production, staging, development or whatever you define, and asks before a command runs
on a guarded one. Part of Tabby Plus. A cheap guard against typing into the wrong window: a safety net, not
a lock.

## Environments and rules

Settings → Environments. An environment has a name, a colour, a badge text and a confirmation mode
(`off`, `dangerous`, `always`). Built in: Production (red, `dangerous`), Staging (amber, `off`),
Development (green, `off`).

No terminal belongs to an environment until a rule says so. Rules are tried top to bottom, the first match wins:

| Rule | Matches |
|---|---|
| Profile is | one profile, by id |
| Profile group matches | the name of the profile's group or of a group around it |
| Profile name matches | the profile name |
| Host matches | the host of an SSH or Telnet profile |

Values are wildcards over the whole value (`*prod*`, `db-??`), case-insensitive, or a regular expression
written as `/^db\d+\.prod\./`. "Add the usual rules" adds `*prod*`, `*stag*` and `*dev*` for group, name and host.

"Set environment for this tab…" in a tab's menu (all its panes), "Set environment for this terminal…" in a
pane's menu, the command palette or the `environments-set` hotkey (unbound) set it by hand for as long as
the tab lives: an environment, none, or back to the rules.

## Marking

The environment's colour becomes the tab colour (the bar and tint Tabby draws for `tab.color`), and each pane
gets a badge with the short name in a corner plus a thin line in that colour. Neither takes mouse input.

## Confirmation

- `dangerous`: Enter is held when the line matches one of the patterns in the settings (`rm -rf`, `mkfs`,
  `dd of=`, `shutdown`, `systemctl stop`, `kill -9`, `DROP TABLE`, `DELETE FROM` without `WHERE`,
  `docker rm`, `kubectl delete`, `terraform destroy`, `git push --force`, …).
- `always`: every Enter on a non-empty line.
- Several lines sent at once (a multi-line paste) always ask on a guarded environment, unless Tabby's own
  "Paste multiple lines?" has just asked.

The dialog shows the command as plain text with control characters made visible, and has the focus on
Cancel. Cancel sends nothing: the line stays in the shell as typed.

### What it can and cannot see

Tabby only sees keys on their way to the shell. It keeps the text typed since the last Enter, in memory
only, and follows Backspace, Ctrl-C and Ctrl-U. It gives up on the line as soon as a key is pressed whose
effect depends on the shell: cursor keys, Home/End, history (Up, Ctrl-R), Tab completion, Ctrl-W, Ctrl-A,
Alt combinations, Delete, a paste with control characters, or a line over 4096 characters. From then until
the next Enter or Ctrl-C the line under the cursor is read off the screen instead (prompt included), and the
dialog says so.

Typed text is shown in the dialog only if the terminal displays it or it matches a dangerous pattern, so a
password typed at a prompt without echo is not shown. It never asks at a line that ends like a password
prompt, nor while a full-screen program has the terminal (vim, less, htop - and tmux or screen).

Colour and confirmation apply from the moment a tab exists, also to a tab that was opened in the background
and never looked at (a workspace with start-up commands, restored tabs); only the badge waits until the
terminal is shown. Such a terminal has no screen yet, so a command sent with its Enter is judged by its own
text (`dangerous` matches it, `always` asks and shows it); for a line it cannot see at all, `dangerous`
lets it through and `always` asks without showing it. Password prompts and full-screen programs cannot be
recognised there. Ctrl-O, which runs the line in bash, counts as Enter.

It does not understand shell grammar. It cannot see what a script, alias or function does, a command
continued over several lines is judged line by line, and a pattern also matches where the word is only an
argument (`man reboot`).

### Patterns

One regular expression per line, case-insensitive. Each is at most 300 characters and is run against at
most the last 2000 characters of a line. A pattern in which a repeated group itself repeats or branches
(`(a+)+`, `(a|ab)*`) is refused, back-references too, and a pattern that takes more than 100 ms once is
switched off until the list changes.

## Config

```yaml
environments:
  items: [{ id, name, label, color, confirm }]
  rules: [{ environment, field: profile|group|name|host, value }]
  dangerousPatterns: [regex, …]
  showBadge: true
  badgePosition: top-right   # or bottom-right
  colorTabs: true
hotkeys:
  environments-set: []
```
