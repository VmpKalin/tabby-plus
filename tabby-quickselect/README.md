# tabby-quickselect

Keyboard "hints" for the terminal, as in WezTerm's quick select, kitty's hints and tmux-thumbs. Part of Tabby Plus.

Press the hotkey: everything on screen that looks like an address, a path or an id gets a short label.
Type the label and the text is on the clipboard. No mouse, no selection.

| | Hotkey id | Default |
|---|---|---|
| Quick select: copy (Shift on the last key: also paste at the prompt) | `quick-select` | `Ctrl-Shift-G`, macOS `⌘-Shift-G` |
| Quick open: only web links, the chosen one opens in the browser | `quick-open` | none |

Both are also in the command palette; "Quick select" is in the terminal's context menu.

- Works on what is visible: the scroll position is respected, and so is the alternate screen (vim, less, htop).
  Each split pane is handled on its own; the focused one gets the labels.
- The newest output (bottom of the screen) gets the shortest labels, starting with the home row. The same text
  gets the same label everywhere it shows.
- Typing narrows the labels, Backspace takes a key back, Esc or any other key cancels. A click, scrolling,
  new output on screen, a resize or leaving the pane cancels as well: the labels belong to the picture they
  were made for.
- Keys pressed in the mode never reach the shell and never trigger a hotkey.
- Shift counts only when it is pressed after the mode started. Shift still held from the hotkey that started it
  (`Ctrl-Shift-G`) is ignored, so typing a label without letting go does the default action: release Shift and
  press it again for the other one. The line at the top of the screen says "Shift pressed now" for this reason.
- A dialog that opens while the mode is on, or the focus moving anywhere else, ends it; the key that was being
  pressed goes to the dialog, not to the terminal behind it.

## What gets a label

Each can be switched off in Settings → Quick select.

| Pattern | Examples |
|---|---|
| URLs | `https://…`, `s3://bucket/key`, `ssh://`, `git@github.com:user/repo.git`, `user@host:/path` |
| IPv4 / IPv6 | `10.0.0.5`, `10.0.0.5:5432`, `10.0.0.0/16`, `fe80::1%eth0`, `2001:db8::/32` |
| MAC addresses | `00:1a:2b:3c:4d:5e`, `00-1A-2B-3C-4D-5E`, `001a.2b3c.4d5e` |
| UUIDs | `123e4567-e89b-12d3-a456-426614174000` |
| Git hashes, container ids, digests | 7–40 or 64 lower-case hex characters with a digit and a letter, `sha256:…` |
| Unix paths | `/var/log/syslog`, `~/.ssh/config`, `./run.sh`, `src/model/screen.ts` |
| Windows paths | `C:\Users\me\file.txt`, `C:/src/app`, `\\server\share\folder` |
| File with line | `src/app.ts:12:5`, `main.go:42`, `Program.cs(12,5)` |
| Email addresses | `ops@example.com` |
| AWS ARNs and resource ids | `arn:aws:iam::123456789012:role/deploy`, `i-…`, `sg-…`, `vpc-…`, `subnet-…`, `ami-…`, `vol-…` and others |
| Kubernetes pod names | `api-server-66b6c48dd5-4jw2x` (pods of a Deployment only) |
| Quoted strings (off by default) | the inside of `"…"`, `'…'` and `` `…` `` |

Where two matches overlap the longer one stays; of two equally long ones, your own pattern, then the more
specific built-in one. A URL or path that the terminal wrapped over several rows is one match. Wide (CJK)
characters are accounted for.

## Your own patterns

Settings → Quick select → "Your own patterns": a name and a JavaScript regular expression. If the expression has
a group in parentheses, the first group is what is copied (`ticket: ([A-Z]+-\d+)` copies `ABC-12`). The "Try
it" box shows what would get a label in a piece of pasted output.

Expressions run on text a remote machine controls, so they are bounded: at most 300 characters, at most 2000
characters of a line and 500 matches per screen, 40 ms per pattern, and a static check that refuses the shapes
that can take exponential or cubic time (`(a+)+`, `(a|ab)+`, `.*a.*b`). The settings page says why an expression
is refused; such a pattern never runs.

## What happens to the picked text

It comes from terminal output, so it is treated as untrusted:

- **Copy**: control characters and bidirectional override characters are removed.
- **Paste** into the prompt: the same, and never a line break, so nothing runs by itself; sent as a bracketed
  paste when the program asked for that (and bracketed paste is on in the terminal settings).
- **Open**: only `http://` and `https://` addresses, without a user name in them, through the same call a
  clicked link uses. Never a file, never another scheme.

## Settings (`quickselect` in the config)

| Key | Default | |
|---|---|---|
| `patterns.<id>` | all `true` except `quoted` | ids: `url`, `arn`, `email`, `uuid`, `mac`, `ipv6`, `ipv4`, `aws-id`, `k8s`, `path-line`, `win-path`, `path`, `hash`, `quoted` |
| `customPatterns` | `[]` | `{ name, regex, ignoreCase, enabled }` |
| `alphabet` | `asdfghjklqwertyuiopzxcvbnm` | letters and digits, best keys first |
| `defaultAction` | `copy` | or `paste` (copy and paste); Shift does the other one |
| `dim` | `true` | darken the screen behind the labels |
| `notify` | `true` | toast with the copied text |

## Limits

- Lines drawn by a full-screen program (tmux, vim) are not known to be wrapped, so a URL such a program broke
  across rows is found only up to the edge.
- Paths with spaces are found only up to the space; turn on "Quoted strings" for quoted ones.
- With the screen reader / non-xterm frontends there is nothing to label: the command does nothing.

## Tests

    node --import ./scripts/test-register.mjs --test "tabby-quickselect/test/*.test.ts"
