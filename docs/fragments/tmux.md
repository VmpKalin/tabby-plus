# tmux integration

## Decisions

- **Attach on connect is an exec request, not typed input.**
  Context: a remote terminal has to survive a dropped connection and "I'll come back to this later".
  Choice: an SSH profile option `tmuxSession`. When set, the shell channel gets its PTY as usual and then an
  `exec` of `tmux -u new-session -A -s '<name>'` instead of a `shell` request.
  Reason: nothing is typed into a shell, so nothing lands in the history or races with the prompt, and
  `new-session -A` is "attach, or create if missing" in one command.

- **Reconnecting re-attaches because the option lives on the profile.**
  Context: manual reconnect, automatic reconnect (`behaviorOnSessionEnd: reconnect`), "press any key to
  reconnect" and tab recovery after a restart all go through `ConnectableTerminalTabComponent.reconnect()` /
  `initializeSession()`, which builds a new `SSHShellSession` from `this.profile`.
  Choice: no reconnect-specific code.
  Reason: `SSHShellSession.start()` reads `profile.options.tmuxSession` every time it opens a channel;
  `refreshConfigProxyForProfile` only re-resolves defaults and keeps explicit options; the recovery token stores
  the whole profile. Checked against the lab through russh: attach, drop the connection, connect again, same
  session with its old screen content.

- **A host without tmux gets a normal shell.**
  Context: russh exposes no exit status, so a tab that exec'ed a missing `tmux` would print
  "command not found" and die.
  Choice: before opening the shell channel, run `tmux -V` on a separate exec channel of the same connection.
  A reply without a version line means "not installed": open a normal shell and print one service line.
  A timeout (5 s) or a refused channel means "cannot tell": try tmux anyway.
  Reason: deterministic, no guessing from how fast a channel closed. Costs one extra round trip per connect.

- **Session names.**
  Choice: `.` and `:` are rewritten to `_` (exactly what tmux does itself, so the name we keep equals the name
  `list-sessions` reports), control characters and names over 200 characters are rejected, a blank name means
  `main`. Everything else (spaces, quotes, unicode, `$()`) is allowed and passed as one single-quoted word.
  Existing sessions are always addressed as `-t '=name'` (exact match, no prefix or pattern matching).

- **`tmux -u` everywhere.**
  Context: an exec channel usually has no locale; tmux 3.3a then prints every non-ASCII character of a session
  name as `_` (seen in the lab: `dé` listed as `d_`), and draws the attached UI for a non-UTF-8 terminal.
  Choice: always pass `-u`. Tabby is always UTF-8.

- **The initial `cd` is skipped for tmux tabs.**
  Context: "remember current directory" types ` cd -- '<dir>'` into the new shell.
  Choice: not done when the channel runs a remote command.
  Reason: it would be typed into whatever runs in the attached session (an editor, for example).

- **Sessions are listed only for hosts that are already reachable without logging in.**
  Choice: every connected SSH tab (one exec channel on its existing authenticated connection, deduplicated by
  `user@host:port` + jump host), running WSL distributions on Windows (`wsl.exe --list --running --quiet`,
  UTF-16LE aware), and the local tmux on Linux/macOS when installed. Never a background connection to a saved
  host, never a stopped WSL distribution (asking it would boot it).

- **The list format.**
  `TBYTMUX:#{session_windows}:#{session_attached}:#{session_created}:#{session_activity}:#{session_name}`.
  The marker lets the parser ignore rc-file noise; the name is last, so no character in it can break the split.
  No exit status is available, so "no server running" / "error connecting to" mean zero sessions,
  "command not found" and friends mean no tmux, anything else is shown as an error.

- **Side panel = a tab type.**
  Context: Tabby has no side-panel extension point. The SFTP panel is an overlay hard-wired into the SSH tab's
  template; the profile tree sidebar is part of the app root.
  Choice: `TmuxSessionsTabComponent`, a `BaseTabComponent` opened from a toolbar button / command
  (`tmux:sessions`, hotkey `tmux-sessions`, unbound by default). Only one exists; the command focuses it.
  Reason: needs no core patch, and a tab can be dragged into a split next to terminals, which is what a side
  panel is. It is restored after a restart (`TabRecoveryProvider`).

- **Attaching from the panel or switcher.**
  SSH: the tab's own profile is copied with `options.tmuxSession` overridden and opened through
  `ProfilesService.openNewTabForProfile`. With "Reuse session for multiple tabs" (default on) the new tab is
  another channel on the open connection: no second login (the multiplexer key is host/port/user/proxy only).
  WSL: a local terminal running `wsl.exe -d <distro> --exec tmux -u new-session -A -s <name>`.
  Local: a local terminal running `tmux -u new-session -A -s <name>`.
  If a tab is already attached to that session, it is focused instead.

- **Renaming follows into open tabs.**
  A tab attached to the renamed session gets its own in-memory profile copy updated, so its next reconnect
  attaches to the renamed session instead of re-creating the old name. Saved profiles are never modified.

- **Switcher source.** `TmuxSwitcherSource` implements `SwitcherSourceProvider`: `getItems()` reads the cache
  synchronously, `refresh()` starts a background query, `changed$` fires when results arrive. The cache is also
  refreshed every 30 s, only while at least one SSH tab is connected. Every exec has an 8 s timeout and errors
  become a per-host status, never an exception.

- **Small duplication instead of a new export.** `tabby-tmux/src/tmux.ts` repeats the quoting and name rules of
  `tabby-ssh/src/session/shellChannel.ts`, because `tabby-ssh/src/index.ts` is outside the area this change
  was allowed to touch. Both copies are unit tested.

## Upstream patches

| File | Change | Why no extension point |
|---|---|---|
| `tabby-ssh/src/api/interfaces.ts` | `SSHProfileOptions.tmuxSession: string \| null` | Profile options are a fixed interface |
| `tabby-ssh/src/profiles.ts` | default `tmuxSession: null` | A key needs a default to exist on the config proxy |
| `tabby-ssh/src/session/shellChannel.ts` | `remoteCommand` channel option; name normalisation, quoting, `tmux -V` probe, `resolveTmuxShellCommand`; `openShellChannelForProfile` is now async and takes an optional notice callback | The shell channel is opened by `tabby-ssh` itself; a plugin cannot choose exec over shell |
| `tabby-ssh/src/session/ssh.ts` | `openShellChannel` body only: `requestExec(options.remoteCommand)` instead of `requestShell()` when set | Same |
| `tabby-ssh/src/session/shell.ts` | `start()`: passes an exec-channel opener for the probe, prints the fallback notice after the tab's clear-on-connect, skips the initial `cd` for remote commands | Same |
| `tabby-ssh/src/components/sshProfileSettings.component.{ts,pug}` | "Attach to a tmux session" row (toggle + name) on the Advanced tab, after "Reuse session for multiple tabs" | Profile settings are one component |
| `tabby-ssh/test/tmuxShellChannel.test.ts` | new tests | |

## Changelog

- SSH profiles: new option **Attach to a tmux session** (Advanced tab). Connecting attaches to the named tmux
  session and creates it if needed; reconnecting brings you back to the same session. Hosts without tmux get a
  normal shell and a one-line notice.
- New **tmux sessions** panel (toolbar button, command palette, optional hotkey): lists tmux sessions of every
  connected SSH host, of running WSL distributions and of the local machine, with attach, new, rename and kill.
- tmux sessions appear in the global switcher; choosing one focuses the tab attached to it or attaches in a
  new tab.

## Test plan

Lab: `test-env/README.md`. Profiles: `lab-key` (127.0.0.1:2203, user `keyuser`, key `test-env/keys/id_ed25519`).

| # | Steps | Expected |
|---|---|---|
| 1 | Edit the `lab-key` profile, Advanced, switch on "Attach to a tmux session" | A name field appears with `main`; switching off hides it |
| 2 | Connect | tmux status bar is visible, session name `main`; `echo $TMUX` is not empty; the shell history on the host has no `tmux` line |
| 3 | Run `top`, then stop the lab container's network or close the laptop lid until the tab shows "session closed"; reconnect | `top` is still running in the same session |
| 4 | Close Tabby Plus with the tab open and start it again | The restored tab is attached to `main` again |
| 5 | Set the name to `my work.1` and connect | Session `my work_1` exists (`tmux ls` on the host) |
| 6 | Use a host without tmux (or temporarily `sudo mv /usr/bin/tmux /usr/bin/tmux.off` on a lab host) and connect | A normal shell opens; one line "tmux is not installed on this host - opening a normal shell instead"; the tab is usable |
| 7 | With the option on, press the tmux detach key (`Ctrl-B d`) | Tab shows "session closed" and offers to reconnect; any key attaches again |
| 8 | With "Remember current directory" on, duplicate a tmux tab | No `cd` command is typed into the session |
| 9 | Click the tmux toolbar button with one SSH tab connected | A "tmux sessions" tab opens listing the host and its sessions with window count, attached/detached and last activity |
| 10 | Click the button again from another tab | The existing panel is focused, no second one |
| 11 | Drag the panel tab into a split next to a terminal | Works like any tab; restored after restart |
| 12 | "New session", enter `build` | A new tab opens attached to `build`; the list shows it as attached and "open in a tab" |
| 13 | "New session" with a name that exists | Error toast "duplicate session: ..." |
| 14 | Rename `build` to `release`, then reconnect the attached tab | The list shows `release`; the tab re-attaches to `release` (no new `build` session appears) |
| 15 | Kill a session | Confirmation dialog naming the session and host, default button is Cancel; after confirming the session is gone and its tab shows "session closed" |
| 16 | Create a session named `it's "odd" $(id) é` | Listed with exactly that name; attach, rename and kill work |
| 17 | Open two tabs to the same host | The host appears once in the panel |
| 18 | Close all SSH tabs | The host disappears from the panel within a second |
| 19 | Windows: start a WSL distribution with tmux, create a session there (`tmux new -d -s wsl1`), press Refresh | Group "WSL: <distro>" lists `wsl1`; Attach opens a local tab inside it. A stopped distribution is not started by the panel |
| 20 | Windows: WSL distribution without tmux | Group shows "tmux is not installed on this host" |
| 21 | Open the global switcher with an SSH tab connected, type a session name | Row of type `tmux` with host and "N windows, attached/detached"; Enter attaches or focuses the tab already attached |
| 22 | Pause the lab container (`docker pause`) and press Refresh | After about 8 s the host shows "Timed out"; the app stays responsive |

## Known gaps

- **Not run in the GUI.** The agent rules forbid launching Electron. Verified instead: webpack builds of both
  packages (templates type-checked), unit tests, and two node scripts that drive the real code against the lab
  host through the real `russh` module (PTY + exec attach, create-if-missing, reconnect, fallback without tmux,
  list/create/rename/kill with odd names, timeout). Layout of the panel, the settings row and the toolbar icon
  are unseen.
- **WSL and Windows paths are untested** (developed on macOS). In particular it is assumed that
  `wsl.exe -d <distro> --exec tmux ...` hands the arguments to tmux unchanged; session names without spaces or
  quotes work under any interpretation. `--exec` uses WSL's default `PATH`, so a tmux outside it (Homebrew on
  Linux) is reported as not installed.
- **No exit status** from russh: results are read from the text tmux prints. A command that fails without
  printing anything would look like success.
- **`behaviorOnSessionEnd: reconnect` plus tmux**: detaching (`Ctrl-B d`) closes the channel, which that setting
  answers with an immediate reconnect, i.e. re-attach. Use the default behaviour, or close the tab, to leave.
- **Login scripts** of a profile still run on a tmux tab; unconditional ones are typed into the attached session
  on every attach.
- **"Open in a tab" is by name**: a tab that switched to another session inside tmux (`Ctrl-B s`) is still
  counted as attached to the session it was opened for.
- **Hosts behind disconnected tabs are not listed**, and saved hosts are never contacted in the background.
  A newly connected host appears on the next refresh (panel focus, switcher open, or within 30 s).
- If `tabby-ssh` is disabled in the plugin settings, `tabby-tmux` cannot load (it imports `SSHTabComponent`).
