# Snippets (`tabby-snippets`)

User documentation, including the full variable syntax, is in `tabby-snippets/README.md`.

## Decisions

- **Placeholder recognition.**
  Context: `{{…}}` is also Go template syntax, which docker/kubectl users type daily (`--format '{{.Names}}'`).
  Choice: `{{` only starts a placeholder when followed (after optional spaces) by a letter, `_`, `@` or `!`;
  anything else is literal text. `\{{` forces a literal for the cases that start with a letter (`{{end}}`).
  Reason: the common Go template forms start with `.`, `-`, `"` or `$` and so need no escaping at all.
- **Backslash rule.**
  Context: `\{{` as the escape collides with Windows paths (`C:\dir\{{name}}`), and Windows is the primary target.
  Choice: backslashes are special only directly in front of `{{`: two give one backslash, an odd one escapes the
  braces. Everywhere else they pass through. `C:\dir\\{{name}}` is a path with a placeholder.
  Reason: keeps ordinary paths and shell escapes untouched and still allows a backslash before a placeholder; the
  editor's live "Sent as" preview shows the result.
- **Strict names, loud errors.**
  Context: the brief asks that malformed placeholders are reported, not dropped.
  Choice: names are letters/digits/`_`/`-` (no spaces or dots). `{{}}`, `{{my var}}`, `{{range .x}}`, unclosed
  `{{name`, unknown `{{@builtin}}`, a default on a secret, and two different definitions of one name are errors.
  A snippet with errors is never sent; the editor shows the messages live, and saving is still allowed.
  Reason: guessing would silently send a different command than the one written.
- **Default vs choice.** `{{name:default}}` takes everything after the first `:` verbatim (so URLs work);
  `{{name|a|b}}` is a choice list, choices may contain `:` but not `|`. Whichever separator comes first decides.
- **Repeated names.** Asked once. Bare repeats inherit the one definition; if any occurrence is `!secret` the
  variable is secret everywhere (safer than the opposite).
- **Built-ins.** `{{@host}}`, `{{@user}}`, `{{@cwd}}`, `{{@clipboard}}`, optional fallback `{{@cwd:/tmp}}`.
  Resolved from the target tab without asking; an unavailable one falls back and otherwise is asked for in the
  prompt. Host/user are read from the tab's profile by duck-typing (`options.host`, `options.user`, the SSH tab's
  `sshSession.authUsername`) so the plugin does not depend on `tabby-ssh`; a local shell gives `os.hostname()` /
  `os.userInfo()`.
- **No quoting of values.** Values are substituted verbatim; the snippet author places quotes.
  Reason: the plugin cannot know the remote shell (bash, PowerShell, cmd, a REPL).
- **Secrets.** `{{!name}}`: password input, fixed-length mask in the preview, never remembered, never in config,
  never in a notification or log (error messages name variables, not values).
- **Remembered values** are stored in `localStorage` (`snippetsLastValues`), not in `config.yaml`.
  Reason: every config write re-applies the whole configuration to all tabs and is pushed by config sync; last-used
  values are window state, like upstream's recent-profiles list.
- **Scope semantics.** A snippet may have profile IDs and/or an `ssh_config`-style host pattern (`*`, `?`, lists,
  `!negation`, `user@host`). Profile OR host match is enough. Matching snippets are listed first; non-matching
  ones are hidden by default (`snippets.scopeMode: filter`) or listed last (`rank`).
- **Sending.** `BaseTerminalTabComponent.sendInput()` on the focused pane (or the right-clicked pane from the
  context menu). Upstream's only paste entry point, `paste()`, reads the clipboard itself, so the snippet text is
  wrapped the same way that method does it, using the public pieces: `frontend.supportsBracketedPaste()` and
  `terminal.bracketedPaste`, line breaks normalised to CR. Paste markers inside the text are stripped so a snippet
  cannot break out of the bracket. Inserting several lines into a terminal without bracketed paste asks first.
  Trailing line breaks are dropped; "run" appends one CR after the closing marker.
- **Own picker instead of `SelectorService`.** The core selector has a single action per row; the picker needs
  Enter vs Ctrl/Cmd/Shift+Enter, scope sections and command previews. It copies the selector's look.
- **Hotkey.** `Ctrl-Shift-S` is upstream's split-right on Windows/Linux, so the default is `Ctrl-Shift-X` there
  (no `Ctrl-Alt` combination: that is AltGr on Windows) and `⌘-Shift-S` on macOS.
- **Reordering** is by move-up/move-down buttons, not drag and drop. Reason: could not be GUI-tested in this
  environment, and buttons are keyboard-accessible.
- **Import** validates strictly (wrong types reject the whole file with a JSON path), ignores unknown fields,
  assigns fresh IDs and skips snippets identical in name+group+command. Export omits IDs.
- **No default snippets** are created; examples are in the README.

## Upstream patches

None. Everything goes through existing extension points (`ConfigProvider`, `HotkeyProvider`, `CommandProvider`,
`SettingsTabProvider`) and public tab API.

## Changelog

- Snippets: named commands with variables, opened with `Ctrl-Shift-X` (`⌘-Shift-S` on macOS), the `{…}` toolbar
  button, the terminal context menu or the command palette.
- Insert a snippet at the prompt (Enter) or run it (Ctrl/Cmd/Shift+Enter); the default action is configurable.
- Variables: `{{name}}`, `{{name:default}}`, `{{env|dev|prod}}`, secret `{{!token}}`, and built-ins
  `{{@host}}`, `{{@user}}`, `{{@cwd}}`, `{{@clipboard}}`; one prompt dialog with a live preview.
- Go templates such as `docker ps --format '{{.Names}}'` work without escaping.
- Snippets can be limited to hosts (patterns) and profiles, grouped, tagged and searched.
- Multi-line snippets are sent as one bracketed paste; option to send to all panes of a split tab.
- Settings → Snippets: add, edit, duplicate, delete, reorder, groups, JSON import and export.

## Test plan

| # | Steps | Expected |
|---|---|---|
| 1 | Settings → Snippets → New snippet: name `Echo`, command `echo {{what:hello}} {{env\|dev\|prod}}`. Save. | Listed under Ungrouped; editor showed "Detected variables" `what = hello`, `env ∈ dev \| prod`. |
| 2 | Focus a PowerShell tab, press `Ctrl-Shift-X`, type `ech`, Enter. In the dialog press Enter. | Dialog has a text field `what` (pre-filled `hello`), a drop-down `env`, a preview. `echo hello dev` appears at the prompt and is **not** executed. |
| 3 | Same, but pick with `Ctrl-Enter`; change `what` to `x`. | `echo x dev` runs. Opening the snippet again pre-fills `x`. |
| 4 | Press `Esc` in the picker, and in the variable dialog. | Nothing is sent; the terminal has focus again. |
| 5 | Snippet `docker ps --format '{{.Names}}'`. Insert it. | Sent unchanged, no dialog. |
| 6 | Snippet `cd C:\Users\\{{user}}\Desktop`. Insert with `user` = your account. | `cd C:\Users\<account>\Desktop` at the prompt. |
| 7 | Snippet `curl -H "X: {{!token}}" https://{{@host}}/`. Use it in an SSH tab, type `abc` as token. | Password field; preview shows `••••••••`; host filled in without asking. Reopen: token field is empty. `config.yaml` and DevTools → Application → Local Storage → `snippetsLastValues` do not contain `abc`. |
| 8 | Same snippet in a local PowerShell tab. | `{{@host}}` is this PC's name. |
| 9 | Snippet `cd {{@cwd}}` in an SSH tab whose shell does not report its directory. | The dialog asks for `@cwd` with the note "Could not be read from this terminal". |
| 10 | Edit a snippet's command to `echo {{my var}} {{}}`. | Red box with two messages; after saving, using it shows an error toast and sends nothing. |
| 11 | Two-line snippet (`echo one` / `echo two`), Insert into bash over SSH (lab-password). | Both lines sit at the prompt unexecuted (bracketed paste). Run: both execute once. |
| 12 | Same snippet, Insert into `cmd.exe`. | A warning asks first ("Bracketed paste is not active…"); Cancel sends nothing. |
| 13 | Split a tab into two shells, enable "Send to all panes of the tab", use a snippet. | Picker footer says "Goes to all 2 panes"; both panes receive it. Disable: only the focused pane does. |
| 14 | Right-click in the non-focused pane → Snippets… → pick one. | It goes to the pane that was right-clicked. |
| 15 | Snippet with "Only for hosts" `127.0.0.1`; open the picker in a tab to lab-password and in a local tab. | First under "For this terminal" in the SSH tab; absent in the local tab. With "Show them last": present, under "For other hosts". |
| 16 | Snippet limited to one profile (tick it in the editor). | Same behaviour by profile. |
| 17 | Create group `Docker`, put two snippets in it, move one up/down, move the group, rename it, delete it. | Order changes persist after restart; deleting the group asks and leaves the snippets ungrouped. |
| 18 | Duplicate a snippet; delete one. | Copy appears right below as "… (copy)"; delete asks for confirmation. |
| 19 | Options → Export, delete all snippets, Options → Import the file; import it again. | All back with groups; second import reports all skipped. File has no `id` fields. |
| 20 | Import a file containing `{"snippets":[{"name":1}]}` and a non-JSON file. | Error toast naming `$.snippets[0].name` / "Not a valid JSON file"; nothing changed. |
| 21 | Settings → Hotkeys: search "Show snippets", rebind. Check `Ctrl-Shift-S` still splits right. | New binding opens the picker. |
| 22 | With the Settings tab active press the hotkey and choose a snippet. | Footer warns "No terminal is focused"; error toast, nothing sent. "Manage snippets" opens Settings → Snippets. |
| 23 | Click the `{…}` toolbar button; open the command palette and search "Snippets". | Both open the picker. |

## Known gaps

- **Not GUI-tested.** The Electron app was not launched (shared machine). Verified: webpack build, repo-wide lint,
  unit tests of the core, and a parse of all four pug templates with the Angular template parser. The plugin
  build is JIT (`jitMode: true`), so template bindings are not type-checked at build time; rows 1-23 above need a
  manual pass, in particular focus return to the terminal after the dialogs and the look of the picker/editor.
- **Translations.** New strings go through `translate`, but no locale files were updated, so the UI
  is English in every language. Syntax error messages from the parser are English only.
- **"Focus all tabs" broadcast** is not followed: it mirrors keystrokes typed into the frontend, while snippets
  are sent with `sendInput()` like upstream's paste. "Focus all panes" is followed.
- **`{{@host}}` / scoping see the profile, not the live session.** An `ssh` typed inside a shell, or a jump to
  another machine, is invisible. The host is the string in the profile (alias, not resolved name).
- **`{{@cwd}}`** depends on the session reporting a directory (local shells; an SSH session only once its shell
  has sent an OSC 1337 `CurrentDir` report); otherwise it is asked for.
- **No drag-and-drop reordering**, and a snippet is moved to another group through its editor.
- **Per-snippet default action** and per-snippet hotkeys are not implemented.
- A default cannot contain `}}`, a choice cannot contain `|`; surrounding spaces of defaults/choices are trimmed.
