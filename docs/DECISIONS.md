# Decisions

One entry per decision: context, choice, reason. Newest at the bottom.

## D1 — Local clone first, GitHub fork later
**Context:** The task says "fork Tabby". Creating a repository under the owner's GitHub account is a public, outward-facing action.
**Choice:** Work in a local clone with `upstream` pointing at Eugeny/tabby and the fork's branch named `main`. No GitHub repository is created and nothing is pushed.
**Reason:** Everything else can proceed without it; publishing is the owner's call. Adding `origin` later is one command.

## D2 — Branding in one module, userData set explicitly
**Context:** Electron derives the user-data directory, single-instance lock and app name from `app/package.json` `name`. Renaming the package would touch many files.
**Choice:** `app/lib/branding.ts` calls `app.setName('Tabby Plus')` and `app.setPath('userData', <appData>/tabby-plus)` before anything else reads them; packaging overrides the package name via `extraMetadata.name`.
**Reason:** Smallest diff against upstream, and a rename is a one-file change.

## D3 — Separate URL scheme and Explorer registry keys
**Context:** Upstream registers `tabby://` and `HKCU\Software\Classes\…\shell\Tabby`.
**Choice:** The fork uses `tabby-plus://` and `…\shell\TabbyPlus`; the NSIS uninstaller only removes the fork's keys and no longer runs upstream's legacy Squirrel uninstaller.
**Reason:** Installing or removing the fork must never change an installed Tabby.

## D4 — Upstream crash reporting and auto-update are off
**Context:** Upstream builds report to the author's Sentry project and update from Eugeny/tabby releases.
**Choice:** Sentry initialises only when `TABBY_PLUS_SENTRY_DSN` is set; update checks are disabled until the fork has its own release feed.
**Reason:** A modified build should not send crash reports to upstream, and an upstream update would replace the fork.

## D5 — No usage analytics
**Context:** Upstream sends `freshInstall`/`launch` events to the author's Mixpanel project when "anonymous usage data" is on (the default).
**Choice:** The fork never sends them (`FORK_ANALYTICS_DISABLED`) and the setting defaults to off.
**Reason:** Launches of a modified build should not be counted in upstream's statistics, and a personal tool needs no telemetry.

---

The sections below were written by the feature work for each area.

## Switcher, host metadata, CLI (`tabby-switcher`)

**Rows are capped at 60, no virtual scroll.**
Context: the switcher has to open in under 100 ms with 50+ tabs and may hold thousands of saved hosts.
Choice: rank everything (5 000 items take 7–22 ms), render the best 60, show "+N" for the rest.
Reason: rendering is the only expensive step and nobody scrolls a finder, they type one more letter.
CDK virtual scroll would add variable-height and keyboard-scroll handling for no gain.

**Ranking is a pure module with fixed scores.**
Context: results have to be predictable and testable.
Choice: `tabby-switcher/src/ranking.ts`: every word must match in some field; a contiguous match scores
100 plus bonuses (start of text +60, word start +40, whole word +15, whole field +40), a subsequence
match at most 90; field weights title 1.0, host 0.8, cwd 0.6, detail and keywords 0.4; favourite +30,
open +15; equal scores ordered by last activity, then title.
Reason: simple enough to reason about from the tests; no dependency.

**Notes, tags and other keywords are matched as substrings only.**
Context: a three-letter subsequence is found in almost any sentence.
Choice: fuzzy (subsequence) matching for title, host and cwd; substring matching for detail and keywords.
A subsequence spread over more than 3× its length + 4 characters is rejected unless every letter is a word start.
Reason: keeps long notes and paths from filling the list with noise.

**A saved profile whose tab is open is not marked "open".**
Context: `isOpen` rows are listed and boosted as running things; the tab itself is already a row.
Choice: the profile row shows "open" in its detail and Enter switches to the tab, but `isOpen` stays false.
Reason: otherwise everything that runs would be listed twice at the top of an empty query.

**The focused tab goes last among open rows on an empty query.**
Reason: it is the one place the user does not want to jump to; the first row is then the most recently active other tab.

**Last activity is output or input, set with a plain assignment.**
Context: the brief asks for a throttled subscription to the output/input streams.
Choice: the handler is `entry.lastActivity = Date.now()` and nothing else.
Reason: that is cheaper than any throttling operator; nothing downstream reacts to it.

**cwd and foreground process are cached per tab.**
Choice: `TabTrackerService` refreshes a tab 300 ms after it opens, is focused, changes title or session,
and all tabs when the switcher opens; at most 4 at a time, at most once per 2 s per tab. An open switcher
re-reads the list when a refresh changed something.
Reason: both calls are asynchronous (and a process-tree query per tab on Windows), `getItems()` must not wait.

**Recently used hosts are recorded when a tab closes (and when opened from the switcher or the CLI).**
Context: profiles can be opened in many ways (selector, settings, hotkey, CLI, recovery at start), and
`AppService` gives no way to tell a recovered tab from a new one.
Choice: on tab close, store `profile id → last activity` in `switcher.recentHosts` (200 newest).
Reason: covers every way of opening without counting every recovered tab as "just used" at start.

**Recent folders: only local tabs, home directory skipped, 30 entries, saved at most every 10 s.**
Reason: every new tab starts in the home directory; recents are bookkeeping and should not rewrite
`config.yaml` on every `cd`. The entry remembers the profile id so a WSL path reopens in the WSL profile.
A folder that no longer exists is removed with an error toast instead of silently opening elsewhere.

**Metadata storage.**
Choice: `tags`, `notes`, `favorite` are extra keys on the user's own profile objects (written through
`ProfilesService.writeProfile`, empty values removed); for built-in and imported profiles they live in
`switcher.profileMeta[<profile id>]`.
Reason: built-in/imported profile objects are regenerated on every start.

**Where "Tags, note & favourite…" is offered.**
Context: `CommandLocation` has no value for the profile list in Settings or the profile selector.
Choice: (1) the switcher row: Ctrl-E / pencil button, Ctrl-D / star button; (2) the tab header context
menu of any tab that belongs to a saved profile.
Reason: no upstream patch needed.

**App hotkeys are disabled while the switcher is open.**
Reason: Ctrl-D, Ctrl-E and the arrows typed into the switcher must not also run app hotkeys. Consequence:
the switcher hotkey does not close it; Esc does.

**`tabby-plus ssh <target>` resolution order.**
Choice: exact profile name → `~/.ssh/config` alias (importer id `openssh-config:<sha256(alias)>` or name
`<alias> (.ssh/config)`) → the same two ignoring case → profile whose host (and user/port if given) equals
the target → quick connect if the target has a user, a port, a dot, a colon or is `localhost` → error toast.
The user's own profiles win over imported ones. Always opens a new tab.
Reason: a bare unknown word is far more likely a mistyped alias than a machine, so it is reported, not dialled.

**Default hotkey `Ctrl-Shift-Space` on all three platforms.**
Reason: free in upstream's defaults; `⌘-Shift-Space` is taken by macOS on some setups.

## Parked tabs and workspaces (`tabby-workspaces`)

#### Parking needs a small core patch, not a plugin-only trick
- **Context:** `AppService.removeTab(tab)` alone does hide a tab and keep it running (the tab body is only
  dropped on `tabRemoved$`, which `removeTab` does not emit), and re-inserting it into `app.tabs` +
  `emitTabsChanged()` + `selectTab()` brings it back without a second body. But three things cannot be fixed
  from a plugin, because core only ever looks at `app.tabs`:
  1. `closeAllTabs()` (window close) never asks hidden tabs `canClose()` and never destroys them;
  2. with `appearance.lastTabClosesWindow`, closing the last *visible* tab closes the window and kills every
     parked session - the check runs in a subscriber core registers first, a plugin cannot get in front of it;
  3. a hidden tab whose process exits fires `tabClosed$` with `tabs.length === 0` and closes the window too.
- **Choice:** `AppService.detachedTabs` + `detachTab()` / `attachTab()` (about 45 lines, see Upstream patches).
- **Reason:** correctness over purity; the patch is additive and covered by `tabby-core/test/detachedTabs.test.mjs`.

#### Parked tabs are stored in localStorage, next to core's `tabsRecovery`
- **Context:** parked tabs must survive a restart, and core's recovery skips anything not in `app.tabs`.
- **Choice:** key `workspacesParkedTabs` holds `{version, tabs: [{id, title, parkedAt, token}]}` where `token`
  is a full recovery token (`includeState: true`, i.e. with scrollback, as core stores for open tabs). Written
  when a tab is parked / unparked / closed, on the tab's own recovery hints, every 30 s, and once more on the
  window close request. Same gates as core: main window only, only while `recoverTabs` is on, and not while
  core is tearing the window down (`TabRecoveryService.enabled === false`).
- **Reason:** this is per-machine session state, not configuration; it may contain terminal contents, which
  must not end up in a synced `config.yaml`.

#### Parked tabs come back lazily after a restart (default)
- **Choice:** after a restart a parked tab is a list entry only ("Not running - starts when unparked"); its
  shell is opened in the saved folder / its SSH connection is made when it is unparked.
  `workspaces.restoreParkedEagerly: true` starts them at launch instead.
- **Reason:** the processes are gone after a restart anyway, so starting N shells and SSH logins (possibly with
  2FA prompts) for tabs the owner put away would only cost time and prompts. Eager start also has to show each
  tab for a moment (see next item), which makes start-up flicker.

#### A background tab has to be shown once before it runs anything
- **Context:** found while reading `BaseTerminalTabComponent`: a terminal creates its frontend, and only then
  its session, the first time it gets focus. Upstream has the same effect at start-up: recovered tabs other
  than the selected one do not start their shell until first visited.
- **Choice:** `services/tabStart.ts#waitUntilStarted` keeps a freshly opened tab selected until its terminals
  report `frontendReady` (3 s cap). Used when a workspace opens several tabs, for "Unpark all" on not-running
  entries, and for eager start. So opening a workspace visibly steps through its tabs once.
- **Reason:** "open the workspace and tab 3's `npm run dev` is running" is the point of the feature. Faking a
  focus event on an off-screen tab was rejected: it moves keyboard focus into a hidden terminal.

#### Toolbar button is a `Command`, not a `ToolbarButtonProvider`
- **Context:** the toolbar reads its buttons once at start-up. `ToolbarButton`s are copied into `Command`s at
  that moment, so a count badge could never change.
- **Choice:** a `CommandProvider` command (`workspaces:parked-tabs`, left toolbar) whose `icon` and `label`
  are getters; the app root re-reads them on every change detection.
- **Reason:** only way to get a live badge without patching the app root. It can be hidden like any command
  through `commandBlacklist`.

#### Activity of parked tabs
- **Choice:** reuse `BaseTabComponent.activity$` (terminals raise it on output; split tabs aggregate their
  panes). The flag only reports the first output, so it is lowered again 2 s after each report to get a
  "last output" time. Output in the first 1.5 s after parking is ignored (full-screen programs redraw when
  their terminal loses focus). The badge turns to the warning colour while any parked tab has unseen output.
- **Optional:** `workspaces.notifyOnParkedProcessExit` (default off) shows a desktop notification when the
  program that was running at parking time exits, via `AppService.observeTabCompletion` (1 s process polling
  per parked tab - the reason it is opt-in). Local terminals only: remote tabs expose no process.

#### Workspaces reuse recovery tokens; profiles are re-resolved by id when opened
- **Choice:** a workspace is `{id, name, createdAt, updatedAt, tabs: RecoveryToken[]}` in
  `config.workspaces.saved`, tokens taken with `includeState: false`. When opening, each pane whose
  `profile.id` still exists (user or built-in profile of the same type) uses the *current* profile with the
  saved working directory; otherwise the snapshot stored in the token is used.
- **Reason:** no parallel format, split layouts come for free, and later edits to a host (address, auth,
  jump host, colours) apply to saved workspaces. The snapshot keeps a workspace usable after its profile was
  deleted.

#### What is stripped from saved tokens (`model/tokens.ts#sanitizeToken`)
- `savedState` (terminal contents) and `restoreFromPTYID`;
- every property whose name looks like a credential, at any depth:
  `/pass(word|phrase|wd)|secret|credential|api[-_]?key|token|totp|^otp$/i` - this also drops such entries
  from a local profile's `env` (e.g. `GITHUB_TOKEN`);
- login `scripts` (they can type passwords).
  Kept: auth *method*, key file *paths*, host, user, port, forwards.
- **Consequence:** for a pane whose profile no longer exists, login scripts and secret-looking environment
  variables are not restored. While the profile exists nothing is lost, since the live profile is used.

#### Start-up commands are an editable string per pane
- **Context:** `getCurrentProcess()` gives the *name* of the first child process of a local shell
  (`node.exe`, `tail`) - no arguments, nothing for remote shells.
- **Choice:** with "Re-run commands" ticked the name is pre-filled per local pane and the editor opens so the
  owner can write the real command line; any terminal pane (also SSH) can be given a command by hand. It is
  stored as `workspaceCommand` on the pane token and typed (followed by Enter) once the session is open and
  its output has been quiet for 400 ms (3 s after opening for shells that print nothing).
- **Reason:** honest about what can be detected; typing into the shell works the same for every shell and
  for remote sessions.

#### "Already open" tracking
- **Choice:** tabs opened from a workspace are remembered in memory. Activating the workspace again (switcher
  or "Open workspace…") focuses the first of them that still exists - unparking it if it was parked. The
  "Open" button in Settings always opens another copy.
- **Reason:** per the brief; tracking is not persisted, after a restart recovered tabs are ordinary tabs.

#### Default hotkeys
- `park-tab`: Ctrl-Shift-H (macOS ⌘-Shift-H), `parked-tabs`: Ctrl-Shift-J (⌘-Shift-J). `unpark-tab`,
  `save-workspace`, `open-workspace` are unbound. None of these combinations is used by upstream defaults.

## Snippets (`tabby-snippets`)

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

## tmux (`tabby-tmux`)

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

## SFTP browser (`tabby-sftp-plus`)

#### Own virtual list instead of `@angular/cdk/scrolling`
- **Context:** panes and the queue must stay responsive with thousands of rows. `app/src/plugins.ts` only shares `@angular/cdk/drag-drop` and `@angular/cdk/clipboard` with plugins, and the plugin webpack config externalises everything matching `/^@angular/`, so `@angular/cdk/scrolling` cannot be loaded from a plugin without changing the app shell.
- **Choice:** a small fixed-row-height virtual list (`src/virtualScroll.ts`, pure and unit-tested). Panes use 26 px rows, the queue 24 px rows. Mouse, keyboard and drag handlers are delegated to the viewport, components are `OnPush`, and scroll handling runs outside the Angular zone.
- **Reason:** no app-shell patch and no new dependency. Measured in a browser harness: a 4000-entry directory renders about 230 DOM nodes in the pane; 4000 queued jobs render about 130 nodes in the queue panel.

#### Where the entry point lives
- **Context:** the SSH tab's own toolbar is hard-coded in `tabby-ssh/src/components/sshTab.component.pug` (not to be touched), and the app toolbar is computed once at start-up (`appRoot.getToolbarButtons`), so a command cannot appear only while an SSH tab is focused.
- **Choice:** one command `sftp-plus:open` (`src/commands.ts`). It is always present in the right toolbar and resolves the active SSH tab (also inside a split) when clicked; without an SSH tab it shows a notice. The same command is offered in the tab context menu locations when the context tab is an SSH tab, and is bound to hotkey id `sftp-plus`.
- **Reason:** the only extension points available without patching `sshTab.component.*`. The hotkey ships unbound (`hotkeys['sftp-plus']: []`) so it cannot collide with a user's bindings.

#### Session sharing and lifetime
- **Context:** the browser must not log in a second time.
- **Choice:** the tab calls `sshTab.sshSession.openSFTP()` and `openExecChannel()` on the existing `SSHSession`, and holds it with `ref()` / `unref()`. It listens to `willDestroy$` and the SFTP channel's `closed$`; when either fires the remote pane is disabled, remote state is dropped, running transfers fail with "The connection was lost", the queue is paused so waiting jobs do not fail one by one, and a hint with Reconnect and Close buttons is shown. Reconnect calls the SSH tab's own `reconnect()` (unless that tab already has a new open session), then attaches to the new session and un-pauses the queue. It never authenticates by itself. If the SSH tab has been closed, only Close is possible.
- **Reason:** SSH auth and reconnect are out of scope for this area, so the existing tab keeps owning them. Side effect to know: while the SFTP tab is open its `ref()` keeps the connection alive even if the SSH terminal tab is closed.

#### Transfer queue
- **Context:** upstream transfers run through `Promise.all` and platform transfer objects with no queueing.
- **Choice:** `src/queue/transferQueue.ts` is a pure class with an injected runner: states queued / active / done / failed / cancelled / skipped, configurable concurrency (default 2, 1 to 8), pause, cancel one / all, retry one / all failed, clear finished, totals, speed and ETA. A cancelled active job keeps its slot until its runner has unwound, so a retry can never overlap the run it replaces.
- **Reason:** testable without Angular, SSH or the file system (26 tests, including a 200 000 job scaling test).

#### Resume: what was investigated and what is implemented
- **Context:** russh's native SFTP file handle exposes only `read(n)`, `writeAll`, `flush` and `shutdown`. There is no seek and no offset argument, so neither side can be resumed by "open and seek".
- **Findings (probe scripts against `lab-password`, OpenSSH, under Electron 43.7.0 as Node):**
  - opening with `WRITE | APPEND` appends at end of file; opening with `WRITE` without `TRUNCATE` writes from offset 0;
  - an exec channel's data stream is binary-safe: the sha256 of `tail -c +N file | head -c M` read through `openExecChannel` matched `dd | sha256sum` on the server;
  - SFTP rename over an existing file fails with `Failure`.
- **Choice:**
  - *Upload resume:* the data goes to `<name>.part`; on resume the engine stats the remote `.part`, opens it with `WRITE | APPEND` and sends the rest. If the stat fails or the remote part is larger than the source, it starts over.
  - *Download resume:* the data goes to `<name>.part` locally; on resume the engine reads the remainder through an exec channel with `tail -c +N 'path' | head -c M` in 32 MiB segments. A capability probe (`tail`, `head`, and `sha256sum` for checksums) runs once per connection; when the probe fails (no shell, no coreutils, restricted account) the download starts over and says so in the job note.
  - `.part` files are kept after a failure or cancel and renamed on success. Replacing an existing remote file goes through a temporary `.tabby-backup-<hex>` name because rename-over fails.
  - Size is always verified. sha256 (Node `crypto` locally, `sha256sum` remotely) is controlled by `sftpPlus.checksum`: `never`, `resumed` (default: only for transfers that were resumed) or `always`. A mismatch deletes the `.part`.
  - Only `.part` files created by this plugin are resumed. An arbitrary existing smaller target is treated as a conflict (overwrite / skip / rename), not as something to append to.
- **Reason:** this is the most that can be done without adding seek to russh. A pure-SFTP download resume needs a russh change, which is out of bounds.

#### Remote stat goes through the native binding
- **Context:** russh's JS `SFTP.stat()` wrapper copies the native result with `Object.assign`, which drops the accessor-backed `permissions` and `mtime`; `SFTPSession.stat()` therefore reports mode 0.
- **Choice:** `src/fs/remoteFs.ts` reads `sftp.inner.stat()` (a private field of the tabby-ssh wrapper) and falls back to the public `stat()` if that shape ever changes.
- **Reason:** modes are needed for the chmod dialog, for keeping the mode when a file is overwritten and for "edit locally". Fixing the wrapper means patching russh. The fallback keeps the feature working, with mode 0, if the private field goes away.

#### Remote home directory through `pwd`
- **Context:** the SFTP wrapper has no realpath, and `readlink('.')` answers `BadMessage`.
- **Choice:** the start directory comes from `pwd` on an exec channel (10 s timeout), falling back to `/`.

#### Conflict handling
- **Choice:** `src/queue/conflict.ts` serialises prompts so only one dialog is open at a time and remembers "apply to all" per batch. Actions: overwrite, skip, rename (`name (1).ext`), and resume when a matching `.part` exists.

#### Folder transfers
- **Choice:** `src/queue/expand.ts` walks the tree breadth-first, creates directories parents first, then queues the files. File symlinks are copied as files; directory symlinks below the top level and broken links are skipped; unreadable directories are reported and the rest continues.
- **Reason:** following nested directory links can loop forever.

#### Delete and local trash
- **Choice:** recursive delete (`removeRecursive` in `src/fs/paneFs.ts`) awaits every unlink / rmdir before removing the parent. Local deletes go to the OS trash with `shell.trashItem` after one confirmation; if the trash is not available the same dialog as for remote files asks for a permanent delete.

#### Edit locally
- **Choice:** `src/editLocally.ts` downloads the file through the queue into its own `fs.mkdtemp` directory under `os.tmpdir()`, opens it with the OS default app, watches the directory, debounces 1 s, and uploads through the queue with overwrite and the original mode restored. Uploads for one file never overlap. All temp directories are removed when the SFTP tab closes.

#### Settings
- **Choice:** `sftpPlus.concurrency` (2), `sftpPlus.showHidden` (false), `sftpPlus.checksum` (`resumed`) through `ConfigProvider`. Concurrency and hidden files are changed in the UI; the checksum mode has no UI and is set in the config file. Nothing secret is stored or logged.

## known_hosts and ssh-config import

#### known_hosts

| Context | Choice | Reason |
|---|---|---|
| Where trusted host keys live | **The OpenSSH file is the source of truth**: `~/.ssh/known_hosts` (`os.homedir()`, i.e. `%USERPROFILE%\.ssh\known_hosts` on Windows), overridable with `ssh.knownHostsFile`. The system file (`/etc/ssh/ssh_known_hosts`, `%PROGRAMDATA%\ssh\ssh_known_hosts`) is read, never written | Same trust as `ssh`/`scp`/`git`; a key accepted in one is known to the other |
| Keys upstream Tabby stored in `config.yaml` (`ssh.knownHosts`) | Kept as a **legacy, read-only secondary store**. It is consulted only when the files say nothing about that key type for the host; it can never override the file in either direction. Nothing is added to it any more. When a legacy entry matches, the key is copied to the file (the legacy store only has a digest, the full key is only available while connecting). "Forget" can delete a legacy entry | Existing users are not re-prompted; the file converges to the complete picture |
| Possible results | `match` (silent), `unknown` (prompt), `new-key-type` (warning prompt), `changed` (blocked), `revoked` (blocked) | See below |
| Host known, but only with other key types | Separate status `new-key-type`: a **warning-level prompt** that lists the known key types, their fingerprints and where they are recorded; never accepted silently, never shown as a plain "unknown host" | OpenSSH avoids the case by preferring the key types it already knows for a host. Tabby's key algorithm order comes from the profile and is set in `SSHSession.start()` (outside this area), so the case can occur for a legitimate server. Blocking it would lock users out of hosts whose `known_hosts` only has e.g. an ECDSA key; accepting it silently would let an attacker downgrade to a key type that is not pinned |
| Changed key | **Blocked.** The dialog shows expected fingerprint(s) with `file:line`, the received fingerprint, and has only "Open known hosts settings" and "Close". Neither changes trust. The component refuses to emit "accept" in this state and the service ignores any answer but "open settings" | Requirement; defence in depth in case the template is edited later |
| Replacing a key | Only in Settings → SSH → Known hosts: "Forget" per entry with a confirmation that shows the fingerprint. The next connection goes through the normal unknown-host prompt | Two deliberate steps, as with `ssh-keygen -R` |
| `ssh.verifyHostKeys = off` (existing upstream option) | Kept. Unknown hosts are accepted without a prompt and nothing is saved (as upstream). A **changed key still warns loudly**: red lines in the terminal with the expected fingerprint and an error notification — but the connection proceeds, because the user switched verification off. A **revoked key is blocked even then** (OpenSSH does the same with `StrictHostKeyChecking=no`). The settings page shows a warning banner while the option is off | The option is an explicit user choice upstream; silently ignoring a changed key is not |
| Several keys of one type for a host | Any matching line is a match (OpenSSH behaviour); `changed` lists all lines of that type | Compatibility with key rotation done the OpenSSH way |
| Non-default port | Looked up as `[host]:port`. If nothing at all is recorded for `[host]:port`, a matching key under the bare host name is accepted (OpenSSH does this too); a different key under the bare name is *not* treated as a change | Compatibility |
| `@revoked` | Hard failure when the key matches a revoked line for the host (or bare host name), even if the same key is also trusted elsewhere | Requirement |
| `@cert-authority` | Not supported for trust (russh has no host certificates). Lines are ignored for matching, kept byte-for-byte, and shown in the list as "certificate authority (not used)" | — |
| Hashed entries | Matched with HMAC-SHA1 (Node `crypto`), compared with `crypto.timingSafeEqual`. `ssh.hashKnownHosts` (default off, like OpenSSH) writes new entries hashed with a 20-byte random salt | — |
| Writing | Append with `O_APPEND` and a single write; existing bytes are never rewritten (a missing final newline gets one first; CRLF files stay CRLF). `.ssh` is created 0700, the file 0600. The file is handled as latin1 so non-UTF-8 bytes survive | Requirement |
| Rewriting (only "Forget") | New content → temp file in the same directory → previous file copied to `known_hosts.old` → rename over the original. Refused if the file changed since it was read. Symlinks are resolved first so they are not replaced | Same as `ssh-keygen -R` |
| Jump hosts / proxies | Each hop is verified under the host name and port of *its own profile* (`profile.options.host/port`), never the forwarded endpoint. Checked in code: `sshTab.setupOneSession` creates one `SSHSession` per hop with that hop's profile | OpenSSH ProxyJump semantics |
| `HostKeyAlias`, `CheckHostIP`, `KnownHostsCommand`, `UpdateHostKeys`, per-host `UserKnownHostsFile` | **Not supported** | Out of scope; IP addresses are not recorded next to names |
| Multiplex retry (`sshTab.initializeSession` retries every failure once) | The service remembers, per host + port + exact key, for 20 s and **for one lookup only**: "rejected" (prompt cancelled), "blocked" (dialog already shown) and "accepted once". The retry therefore gets the same answer without a second dialog. A rejection cannot turn into acceptance: nothing in the cache upgrades a decision, and an expired/consumed entry leads to a fresh prompt or block | Requirement; file not owned by this area |
| Several tabs connecting to one unknown host at once | One dialog; all waiting connections share the answer | Otherwise restoring N tabs stacks N identical prompts |
| Known_hosts unreadable (I/O error other than "missing"/"no access") | Connection refused with a message when verification is on | Fail closed |

#### ~/.ssh/config import

| Context | Choice | Reason |
|---|---|---|
| Evaluation of the config | The `ssh-config` package is used **only as a parser**. Its `compute()` is not used; a small evaluator in `sshConfigImport.ts` replaces it | `compute()` (v5.3.0) runs `Match exec` commands through a shell and `nslookup` for `CanonicalizeHostName` — during a profile listing; it cannot apply an `Include` inside a `Host` block conditionally; and its glob treats `?` as "zero or one". The evaluator was compared against `ssh -G` (OpenSSH 10.3) for wildcard, negation, first-value-wins, conditional Include, `Match originalhost` and case handling |
| `Match` | `Match all` and `Match originalhost <patterns>` are applied (they need no runtime knowledge). **Every other Match block is skipped as a whole** with a console warning; the blocks before and after are unaffected | `host`, `user`, `exec`, `canonical`, `final`, `tagged`, `localnetwork` depend on facts only known while connecting |
| Ids | Unchanged scheme `openssh-config:<sha256(alias)>`. Generated jump profiles: `openssh-config:<sha256("proxyjump:" + chain)>` | Existing references stay valid; re-import is idempotent |
| `ProxyJump a,b,c` and `user@host:port` | Hop profiles are generated and chained through `jumpHost`. A plain alias as first/only hop is that alias's own profile (created if it has no `Host` entry). Any other hop gets a generated profile named `<chain> (.ssh/config jump)` computed from the host's configuration with user/port overridden; hops after the first are forced through the previous hop, ignoring their own `ProxyJump` (as `ssh -J` does). `ProxyJump none` disables. Jump loops are detected and cut | No dangling ids; OpenSSH semantics |
| `ProxyJump` vs `ProxyCommand` | Whichever comes first in the configuration wins; `ProxyCommand none` disables. `%h %p %r %n %%` are expanded in ProxyCommand | OpenSSH semantics; Tabby runs the command literally |
| `Include` | Globs, several patterns per line, quoted paths, relative paths (→ `~/.ssh/`), `~`, nesting up to 16 levels, cycle guard, cap of 2000 included files. An Include inside a `Host` block applies only to that host; an alias declared in such a conditionally included file is listed only if it can take effect | OpenSSH semantics |
| Forwards | `port`, `bind:port`, `[v6]:port`, `addr/port`, `*:port`, `:port`; unix sockets and `RemoteForward <port>` (remote SOCKS) are skipped with a warning | Tabby cannot represent them |
| `IdentityFile` | All values from all matching blocks, de-duplicated; `~`, `%d %h %r %u %n %%` expanded; `none` dropped; Windows paths and quoted paths with spaces kept intact; relative paths left as written | — |
| Home directory | `os.homedir()` everywhere (also in `PrivateKeyLocator`, which used `process.env.HOME!`) | `HOME` is not set on Windows |
| Cache | Memory and disk cache (`ssh-profiles-cache.json`) are keyed by a **signature** = SHA-256 over converter version, home dir, platform, local user and the content of every file read (plus glob results) | The old key was the newest mtime only, so a cache survived converter upgrades and missed edits that keep the mtime |
| `ssh.configImport` | `linked` (default; read-only profiles that follow the file) or `off` (file not read) | Requirement |
| "Copy to my profiles" | There is no extension point for the profile context menus (`profileTree.component.ts` and `profilesSettingsTab.component.pug` build them inline), so the action lives in Settings → SSH → "Hosts from ~/.ssh/config": per host and "Copy all imported hosts" | No core patch needed |
| Copy semantics | New id, name without the suffix, placed in a user group named "Imported from .ssh/config" (created on first use; a user group is needed because built-in group names are not group ids). The jump chain is copied along and re-linked to the copies. The copy stores `importedFrom: { id, options }` | Copies must keep working with the import switched off |
| Copying again | Matched on `importedFrom.id` → never a duplicate. Three-way update per option: an option is replaced by the new imported value only if it still equals the value imported last time; anything the user changed (and name, group, colour, extra options) is kept | Requirement |
| Jump-host picker | Lists imported (built-in) SSH profiles too; templates excluded | Requirement |

## SSH errors, reconnect, port forwards, 2FA form

**Error mapping is one pure module with a `kind`**
- Context: raw Rust enum / OS error strings reached the terminal, toasts and logs (`Keys(SshKey(Crypto))`, `Connection refused (os error 61)`, `ChannelOpenFailure(ConnectFailed)`).
- Choice: `tabby-ssh/src/session/errors.ts` (`describeSSHError`) maps an error plus the context it happened in (stage, host, hop, bind port) to `{ kind, message, hint, detail, retryable }`. Call sites attach context with `tagSSHError` / `SSHConnectionError`. The raw text is always kept as `detail` and printed after the friendly line.
- Reason: the same raw string means different things in different places (`ChannelOpenFailure(ConnectFailed)` is "MaxSessions reached" for a shell channel, "jump host cannot reach target" for a tunnel, "forward target down" for a forwarded connection; verified against the lab). The `kind` also drives the two policy decisions below, so they are tested with the same table. Messages are English only (the upstream service messages in `ssh.ts` are not translated either).

**Connect timeout: 20 s by default, implemented in JS and paused during the host key prompt**
- Context: `readyTimeout` defaulted to "wait for the OS" (75 s on macOS, 21 s on Windows). Measured: russh's native `connectionTimeoutSeconds` keeps running while the host key callback waits, so with a timeout set, a user who reads the fingerprint for longer than the timeout was disconnected; it does not cover the TCP connect at all.
- Choice: `ConnectDeadline` (pure, tested) races transport creation and the SSH handshake against `readyTimeout || 20 s`, is paused while `verifyHostKey` runs and restarts afterwards. The native option is no longer passed.
- Reason: one timeout that covers DNS/TCP/handshake, never the user's own reading time.

**Multiplex retry only when a shared connection was really used and could be the cause**
- Context: every failed connect was attempted twice (second time with connection sharing off), duplicating password prompts, host key prompts and error lines.
- Choice: `shouldRetryWithoutMultiplexing(kind, reusedSharedConnection)`: retry only if the attempt reused an already-open connection (target or a jump host) AND the failure is `session-channel-rejected` (MaxSessions), `connection-lost` (stale shared transport) or `unknown`. Never for auth failures, cancelled prompts, rejected host keys (`UnknownKey`), DNS/refused/timeout/unreachable, key or algorithm problems, or a jump host that cannot reach the target.
- Reason: with nothing shared the second attempt is identical. A rejected or blocked host key is therefore prompted and reported exactly once.

**A stored password is deleted only when the server rejected that password**
- Context: upstream deleted the stored password after any failed authentication (also after a cancelled prompt, a dropped connection or a wrong OTP).
- Choice: deletion happens at the point of rejection: the `password` method failed with the stored password (no partial success), or a keyboard-interactive round that was answered with the stored password alone was followed by failure or by the same password prompt again. A wrong one-time code after a correct password does not delete it.

**Clean end vs lost connection**
- Choice: `SSHSession.connectionLost` is set when the transport reports a disconnect that this side did not start (also when the jump host under a session goes away). The shell channel closing while the transport is alive (`exit`, logout, a remote command such as `tmux attach` detaching) is a clean end. Measured in the lab: `exit` gives channel EOF + close and no disconnect; killing the server-side `sshd` gives only the disconnect.
- Only a lost connection is reconnected automatically. This changes `behaviorOnSessionEnd: reconnect`: upstream reconnected immediately after every end, including a typed `exit` and a tmux detach; now a clean end shows "Session on host ended at HH:MM — press R to reconnect". With `auto`, upstream behaviour is kept (tab closes after `exit`/Ctrl+D).
- Telnet and serial tabs share the base class; they cannot tell the two apart, so there every end that was not `close`/`quit` counts as a loss (as upstream, but now with backoff).

**Reconnect policy**
- Opt-in: per profile with "When session ends: Reconnect", or globally with `ssh.reconnect.auto` (applies to SSH profiles on the default `auto` behaviour; `keep` and `close` are respected).
- Schedule: `baseDelay` 1 s, doubling, capped at `maxDelay` 60 s, each wait shortened by up to 20 % random jitter so tabs that dropped together do not reconnect together. The attempt counter resets only after a connection stayed up `stableAfter` 30 s, so a server that accepts and drops is not hammered.
- `maxAttempts` default 0 = unlimited. Reason: the feature is opt-in, capped at one attempt per minute, always visible and cancellable with Ctrl+C / Esc in the tab; the common case (laptop back from sleep, VPN back) should recover without the user counting attempts.
- A failed attempt schedules the next one only if the error is retryable (network-level). Authentication failures, rejected host keys, key/algorithm/config errors stop the sequence and leave "press R to reconnect": retrying those automatically can lock accounts.
- A failed initial connect never starts automatic retries; it ends in "Could not connect to host — press R to retry".
- "Press any key to reconnect" became R / Enter, so a stray key (or a paste) no longer reconnects.
- The toolbar/command "Reconnect" no longer closes the tab for profiles with "close"/"auto" behaviour while it replaces the session.

**Ad hoc port forwards after reconnect**
- Choice: when a session ends it remembers the forwards that were added in the Ports panel (and whether each was running). The tab hands them to the new session after a successful reconnect; the list is handed out once, so of several tabs sharing a connection only one re-creates them. Forwards from the profile are re-added from the profile as before.

**Ports panel**
- Stop keeps the row (state `stopped`), Remove deletes it. A forward that fails to start stays in the list in state `error` with the readable message on its row and can be started again. Stop also closes established connections (`server.close()` alone left them open). Counters are per forward: open connections, bytes sent (listener side into the tunnel), bytes received.
- The modal is `OnPush` and redraws at most every 500 ms from the counters' change stream.
- The settings for automatic reconnect are a separate settings tab ("SSH reconnect") because `sshSettingsTab.component.*` is owned by another branch; the component (`ssh-reconnect-settings`) can be embedded there instead with one line.

**Keyboard-interactive**
- All prompts of a round are one form; Enter moves to the next field and submits in the last; Esc or Cancel aborts authentication (no further methods are tried, no password modal pops up afterwards).
- "Save password" is offered only when the round contains a hidden prompt that asks for a password and not a one-time code (`isPasswordLikePrompt`: "One-time password", "Verification code", "Passcode", "Token", "PIN", … are excluded). The password is stored after authentication succeeded, under the resolved user name; upstream stored it when the field was left, under the profile's (possibly empty) user name.
- A round that asks for nothing but the password is answered with the stored password without a dialog (once); a mixed round is shown with the password prefilled.
- The prompt carries the profile and user it belongs to, so a jump host's prompt shows and stores against the jump host.
- Protocol behaviour observed with russh against the lab: `lab-kbdmulti` (asyncssh) sends round 1 name "Lab login", instruction "Two answers are required in this round.", prompts `Password: ` (hidden) + `Token (echoed): ` (visible); round 2 name "Confirm", one visible prompt. `lab-totp` (OpenSSH + PAM) sends `Password: ` then `Verification code: ` (both hidden, empty name/instruction), then a third round with zero prompts that must be answered with an empty list. A wrong password there fails after ~2 s without asking again.

## Terminal list in a side column, import of external terminals (2026-12-10)

- **Context:** the user wants all open terminals in a collapsible column on the left with a hotkey, instead of tabs on top. **Choice:** reuse upstream's vertical tab bar (`appearance.tabsLocation`), make `left` the default, and add collapsing in a plugin (`tabby-sidebar`) that narrows the column through the `--side-tab-width` variable of `app-root`. **Reason:** drag-reorder, tab menus, colours, activity and progress marks already work there; a second tab list would duplicate them, and the only core change is one default value.
- **Context:** collapsed width. **Choice:** a strip with the tab numbers (52 px; on macOS as wide as the window buttons that sit above it) rather than hiding the column completely. **Reason:** the terminals stay one click away, and on macOS a zero-width column would put the window buttons over the terminal.
- **Context:** "import an open terminal into the app". **Choice:** list shells running under other applications and open a tab with the same shell in the same folder; do not try to take over the running process. **Reason:** macOS and Windows have no supported way to move a running process to another terminal (Linux has `reptyr`, which needs ptrace permission and breaks with many programs). The notice after an import says that the foreground program stayed behind. A live hand-over is only possible for sessions that already run inside tmux.
- **Context:** finding external terminals. **Choice:** `ps` plus `lsof` (macOS) or `/proc` (Linux) for the folder; on Windows a CIM process query, shells counted only below a known terminal host, folder through `native-process-working-directory`. No new dependency. **Reason:** these tools are present on every supported system; Windows has no controlling-terminal notion, so the host list is the only way to skip service shells.
- **Context:** my test runs shared the Electron data folder with the user's daily copy and left 54 remembered tabs in it. **Choice:** `TABBY_PLUS_USER_DATA_DIR` in `app/lib/branding.ts`. **Reason:** `TABBY_CONFIG_DIRECTORY` only moves `config.yaml`.
- **Context:** "Open terminal here" in Finder on macOS: upstream ships Automator workflows with the fixed path `/Applications/Tabby.app/Contents/MacOS/tabby`, which never matches the fork. **Choice:** the repository copies carry a placeholder; on install (and at each start while installed) the workflow is copied to `~/Library/Services` and the placeholder replaced by the shell-quoted path of the running executable. Upstream's code signatures of the workflows are dropped. **Reason:** works for any install location and name; a modified workflow cannot keep a foreign signature, and services in the user's own `~/Library/Services` do not need one.
- **Context:** the user wants imported sessions to come with their history, not only the folder. **Choice:** for Terminal.app read the tab's scrolling buffer through its scripting dictionary (`history of tab`, matched by `tty`; checked in `Terminal.sdef`) with `osascript`, and print it into the new tab's screen before the shell's prompt. Control characters are stripped, the text is dimmed and capped at `import.scrollbackLines`. The device name is passed as a script argument. **Reason:** it is the only supported way to read another terminal's screen; the text is plain (Terminal gives no colours). Nothing is typed into the other terminal, so the shell's in-memory command history (Up arrow) is not transferred: that would need sending `fc -W` into someone's live session. VS Code and other hosts expose no buffer; they import the folder only. iTerm2 has a similar dictionary but is not installed here, so it is left for later rather than written untested.

## Application menu, hotkey hints (2026-12-12)

- **Context:** the macOS menu bar had only Edit/View/Window with system roles. **Choice:** the renderer describes the action menus as a list of hotkey IDs (`tabby-electron/src/appMenu.ts`) with names from the hotkey providers and accelerators from the user's bindings, and sends it to the main process (`app:set-menu`); choosing an item sends the hotkey ID back (`host:menu-hotkey`) and `HotkeysService.trigger()` runs it like the key press. **Reason:** the menu lives in the main process but only the renderer knows actions, plugins and bindings; going through hotkey IDs means a menu item does exactly what its keys do and needs no per-action code. The main process validates the description (shape, lengths, role whitelist).
- **Context:** on macOS an accelerator shown in a menu is also registered, so one key press could reach both the page's key handler and the menu. **Choice:** a menu-triggered hotkey is dropped when the same hotkey fired from the keyboard within 400 ms. **Reason:** Electron's `registerAccelerator: false` is not available on macOS. Not observed either way: real key presses cannot be sent through the menu bar in automated tests.
- **Context:** hotkeys shown in tooltips. **Choice:** `appRoot` builds the tooltip from the command's `hotkey` field and the config (`tabby-core/src/hotkeyLabel.ts`). **Reason:** the toolbar is rendered by core; there is no hook for tooltips.
- **Context:** Tabby saves the whole `hotkeys` section once the config is written, so a default added later never reaches existing configs. **Choice:** a one-time migration (`sidebar.hotkeyDefaults`) fills the three newly bound hotkeys only where they are saved as empty. **Reason:** an empty saved binding cannot be told apart from one the user cleared, so it runs once and never again.

## SSH keep-alive default (2026-12-13)

- **Context:** after the network drops, an SSH tab stayed frozen for a long time before reporting the loss. **Choice:** default `keepaliveCountMax` 10 → 3 with the unchanged 5 s interval, so a silent link is reported after about 15 s and automatic reconnect (if enabled) starts then. **Reason:** 50 s of a frozen terminal is longer than anyone waits; 15 s still rides out a short Wi-Fi roam. It is a per-profile setting for links that need more patience. Sessions started with the system `ssh` in a local tab are outside the application: they need `ServerAliveInterval`/`ServerAliveCountMax` in `~/.ssh/config`.

## Servers from host files (2026-12-17)

- **Context:** the user will work with many SSH servers and wants to point the application at a host file and open any server in it. Only `~/.ssh/config` was read, and its hosts showed up only in the switcher and profile lists. **Choice:** a plugin with a panel (`tabby-hosts`) that reads any number of files, where they are, without copying them into the config. **Reason:** the file stays the single source; edits appear by themselves.
- **Context:** "host file" can mean several things. **Choice:** detect SSH config, Ansible INI/YAML, `/etc/hosts` and plain lists by content. **Reason:** asking for a format is a question the file already answers.
- **Context:** the servers must also work in the switcher and as jump hosts. **Choice:** provide them through tabby-ssh's `SSHProfileImporter`; ids are made from the file's id and the server's name. **Reason:** existing extension point; favourites and notes survive an address change.
- **Context:** inventories may hold passwords. **Choice:** only a fixed set of connection variables is read; YAML errors are reported by line number without the text. **Reason:** profiles end up in recent lists and tab recovery, which are plain text.
- **Context:** showing which servers are available. **Choice:** a TCP connect to the SSH port, on request, 16 at a time, 3 s timeout; servers behind a jump host or proxy are marked as not checked. **Reason:** probing a whole inventory unasked looks like a port scan to the people who run the network.
- **Context:** servers of one host file as jump host of another. **Choice:** not offered in the form. **Reason:** two files could then point at each other, and a jump loop recurses on connect.
- **Context:** signing with a key the agent does not hold leaves the russh connection unusable, so the key file tried next fails too. **Choice:** ask the agent for its identities over russh's own agent stream and skip keys it does not have; if it does not answer within 2 s, behave as before. **Reason:** trying key files before the agent would ask for passphrases the agent makes unnecessary.

## README, pictures and video for publishing (2026-12-18)

- **Context:** the fork is to be opened as open source and needs pictures, but the application reads the real `~/.ssh/config` of whoever runs it. **Choice:** pictures are taken from a made-up home folder (`HOME` set for the run) against throw-away Docker servers with invented names and documentation addresses (`promo/demo`). **Reason:** nothing private can get into a picture, and anyone can make the pictures again.
- **Context:** the invented staging addresses cannot answer an availability check. **Choice:** the capture script fills in that one result; the README and `promo/README.md` say so. **Reason:** real servers reachable from a laptop would have had to be exposed or be someone's real machines.
- **Context:** the video. **Choice:** Remotion, in `promo/` with its own `package.json`, outside the application's build. **Reason:** the user asked for it; its licence is not an open-source one, so the application must not depend on it.
- **Context:** GitHub does not play a video file from the repository inside a README. **Choice:** a GIF (800 px, 10 frames a second, about 5 MB) in the README with a link to the MP4. **Reason:** it plays without any upload outside the repository.
- **Context:** the README was Tabby's with a note on top: its badges, downloads and donation link all belong to upstream. **Choice:** a new README for the fork with credit to Tabby and an honest status (macOS used daily, Windows and Linux not built, unsigned, weak vault). The translated `README.*.md` and `docs/readme*.png` stay as upstream's. **Reason:** deleting upstream files makes every later merge harder; the new README says they describe Tabby.
- **Context:** tabs opened from the Servers panel were titled "web-1 (.ssh/config)", and the panel repeated the full path of `~/.ssh/config` next to its title. **Choice:** the tab gets the plain name; the path is shown only for added files. **Reason:** seen while taking the pictures; both were noise.

## Preparing the repository for publishing (2026-12-18)

- **Context:** upstream's workflows sign with DigiCert and Apple certificates, upload to Sentry, packagecloud, Keygen and Firebase, and run a full package matrix on every push. In a fork none of the secrets exist, so most jobs would fail or burn build minutes. **Choice:** delete `build.yml`, `release.yml` and `docs.yml`; add `ci.yml` (tests and lint) and `packages.yml` (unsigned Windows x64, Linux x64, macOS arm64 packages, started by hand). **Reason:** new small files are easier to keep right than a 550-line file edited around missing secrets. Neither new workflow has run yet: there is no remote.
- **Context:** `FUNDING.yml` points at Tabby's author; `stale.yml` and `dependabot.yml` (daily, 12 folders, up to 20 pull requests each) are tuned for upstream's team. **Choice:** deleted. **Reason:** a "Sponsor" button on the fork must not suggest the money goes to the fork, and one person cannot answer that many automatic pull requests. GitHub's security alerts work without the file.
- **Context:** issue templates sent reporters to upstream's tracker. **Choice:** point at this repository, and at upstream only for problems that also occur in unmodified Tabby. **Reason:** upstream should not get reports about fork features.
- **Context:** a macOS package with no signature is killed at start on Apple silicon, and there is no Apple Developer ID. **Choice:** the `Packages` workflow signs the app ad hoc (`codesign -s -`, the same call as `scripts/install-macos-local.sh`) through an `afterPack` step switched on by `ADHOC_SIGN=1`; the README explains the Gatekeeper and SmartScreen warnings. **Reason:** it costs nothing and makes the download usable; a Developer ID with notarisation is the step to take if the tool gets users.

## Security review (2026-12-20)

- **Context:** the tool is published and used against real servers; the user asked for the dangerous spots to be found and covered. **Choice:** four read-only reviews by area, each finding checked against the code, then fixed with tests; the result is `docs/SECURITY_REVIEW.md`. **Reason:** one document that says what was looked at, what was wrong and what is still open is more useful than scattered fixes.
- **Context:** an SSH config added in the Servers panel may come from a team repository or a wiki. **Choice:** `ProxyCommand`, agent and X11 forwarding and port forwards are not read from added files; `~/.ssh/config` keeps them. **Reason:** these directives run programs or lend out the agent, and the panel has no room to show them per host. The user's own configuration is trusted as before.
- **Context:** a known host that presents another key type. **Choice:** ask for the key types on record first instead of turning the "new key type" prompt into a block. **Reason:** this is what OpenSSH does; a block would also hit servers that really added a key type.
- **Context:** variables in snippets that hold secrets but are not marked with `!`. **Choice:** a name containing pass, secret, token, key, otp or pwd makes the variable secret. **Reason:** wrongly masking `{{keyspace}}` costs little; remembering a password in plain text does not.
- **Context:** "Edit locally" for scripts. **Choice:** ask every time for names the system may run (`.sh`, `.py`, `.js` included). **Reason:** which handler opens them depends on the machine; a question with Cancel as default is cheaper than a script run by accident.

## Seven features from other terminals (2026-12-20)

- **Context:** the user picked seven features (environment marks with a production guard, command blocks, finish notifications, tunnels, triggers, quick select, session log). **Choice:** six new plugins, one agent each, then three independent read-only reviews and a round of fixes before anything was committed. **Reason:** the plugins touch disjoint folders; the reviews found 30 defects the authors' own tests did not, among them one that would have stopped the application from starting.
- **Context:** blocks and finish notifications both need to know where a command starts and ends. **Choice:** one plugin, `tabby-blocks`, on OSC 133 marks; no guessing of prompts by pattern. **Reason:** the marks are what other terminals use, and a guessed prompt is wrong often enough to make copy-output dangerous.
- **Context:** shell integration needs lines in the shell's start-up file. **Choice:** the settings page shows the snippet with a Copy button; nothing is written to start-up files or injected into SSH sessions. **Reason:** editing a user's rc files, or typing into a remote shell at login, is intrusive and hard to undo.
- **Context:** a program can send a `cmdline_url` with a mark, claiming what the command was. **Choice:** "copy command" only ever copies the text read from the screen. **Reason:** output of `cat file` could otherwise put `curl … | sh` on the clipboard for a block that shows `ls`.
- **Context:** the production guard has to know the command before Enter is sent, and a terminal only sees key presses. **Choice:** follow the typed line while that is reliable, fall back to the line on screen, ask on patterns (`dangerous`) or always; never ask in the alternate screen or at a password prompt. **Reason:** parsing shell grammar is out of reach; asking once too often on production is the cheaper mistake. tmux runs in the alternate screen, so the guard is silent there, which is the largest gap and is documented.
- **Context:** tabs that were never shown have no decorators attached, yet workspaces type start-up commands into them. **Choice:** the environments plugin tracks tabs from application start and pushes its guard when the session appears, not when the pane is first shown. **Reason:** found in review: a workspace command would have run on production unasked.
- **Context:** no assignment rule can be right for everyone. **Choice:** environments ship without rules; one button adds `*prod*`, `*stag*`, `*dev*`. **Reason:** dialogs that appear because a host happens to be called `reproduce-1` would be a surprising default.
- **Context:** a tunnel carries other programs' traffic with nobody looking at a terminal. **Choice:** tunnels run on the unmodified `SSHSession.start()` path, and set `refuseChangedHostKey`, a new switch honoured inside host key verification before authentication. **Reason:** with verification switched off a tab warns and continues; for a tunnel there is no one to read the warning.
- **Context:** iTerm2's triggers can type text or run a program. **Choice:** highlight, notify, mark, bell only. **Reason:** the text a trigger reacts to is chosen by the remote side, so those two actions are an injection path.
- **Context:** user-written regular expressions run on untrusted text in triggers, quick select and the guard, and JavaScript cannot interrupt a match. **Choice:** each plugin refuses shapes that can blow up (nested repetition, ambiguous alternatives, back-references get a short line), caps line length and match count, and switches off an expression that proves slow. **Reason:** refusing a few harmless expressions is better than a frozen window. The three plugins each have their own check; merging them into one shared module is open.
- **Context:** quick select pastes text taken from the screen. **Choice:** one line, control and bidi characters removed, bracketed paste when the shell has it, only http/https for "open". **Reason:** the same rules as snippets: what a server printed must not be able to press Enter.
- **Context:** the owner's rule is never to log passwords, and a session log is a log. **Choice:** output only, off by default, a visible REC badge, redaction that is labelled best effort, a question first on tabs that echo typed input locally, and auto-record rules confirmed per computer in local storage rather than in the configuration. **Reason:** the feature was asked for; these are the limits under which it does not record what is typed at a normal password prompt and cannot be switched on by a synced file. What programs print does end up in the file, and the settings page says so.
- **Context:** where logs go. **Choice:** `session-logs` next to the configuration file, not Documents. **Reason:** on Windows 11 Documents is usually synced to OneDrive.
- **Context:** retention. **Choice:** nothing is deleted unless a limit is set, and then only files carrying the plugin's own header. **Reason:** the user can point the plugin at any folder.
- **Context:** hotkeys. **Choice:** only quick select has a default (`Ctrl-Shift-G` / `⌘-Shift-G`); everything else is unbound and in the command palette. **Reason:** the free chords are few, and six plugins choosing defaults independently would collide.

## The About page (2026-12-20)

- **Context:** Settings → Application still showed "Tabby", a "Check for updates" button, Tabby's Discord, and links that opened upstream's repository, issue form and release notes. **Choice:** the page names Tabby Plus and links to this repository and its changelog; Discord is gone; one entry "Based on Tabby" links to upstream; the update button is replaced by a sentence saying the build does not update itself. The toggles "Enable analytics" and "Automatic Updates" are removed. **Reason:** fork problems must not land in upstream's tracker or chat, and a button or toggle that does nothing (updates and analytics are switched off in the fork) misleads. Translated sentences that mention Tabby elsewhere ("Thank you for downloading Tabby!", vault texts) are left: changing them loses every translation.

## What is still upstream's (2026-12-20)

- **Context:** the application should read as its own product while naming Tabby as its base. About 30 user-visible strings still said "Tabby", most of them translated into 26 languages. **Choice:** replace the name when translations load (`tabby-core/src/forkBranding.ts`), keep "Tabby Web" and three strings that mean the original ("Based on Tabby", "Changes compared to Tabby", "Help translate Tabby"). **Reason:** changing the English strings would drop their Ukrainian and every other translation; the rule is one function with tests.
- **Context:** on Windows, enabling shell integration deleted the registry keys "Open Tabby here" and "Paste path into Tabby" — upstream's clean-up of its own old keys. **Choice:** removed. **Reason:** in the fork those keys belong to an installed Tabby, which this application must not change.
- **Context:** pointers to the original. **Choice:** kept on purpose: "Based on Tabby" on the About page and in the Help menu, the copyright line "Tabby Developers, Tabby Plus contributors" (the MIT licence requires upstream's notice), `LICENSE`, the authors of upstream's packages, the translated `README.*.md`, `HACKING.md`, the Tabby documentation link for working-directory detection, Tabby Web for config sync, the plugin manager (plugins for Tabby work here), and the "Tabby Default" colour schemes (their names are stored in configurations). **Reason:** these are true statements about where the code and services come from, not branding.
- **Context:** `TERM_PROGRAM=Tabby` in local shells. **Choice:** kept. **Reason:** scripts and tools that check it expect Tabby's behaviour, which this application has; a new value would only switch their support off.
- **Context:** the application icon and the logo on the About and start pages are Tabby's. **Choice:** left for now. **Reason:** a new icon is design work of its own; listed as open.

## Output types and the viewer (2026-12-21)

- **Context:** the user wants to see at a glance what each command printed. **Choice:** a band and a label per block, and a separate pane that shows a copy of the output rendered; the terminal's own text is never replaced. **Reason:** replacing text in the grid breaks selection, scrolling, tmux and programs that redraw the screen.
- **Context:** guessing the type. **Choice:** the command gives a hint, the output must confirm it, content alone needs clear evidence, and `ERR` is used only when no other type fits. **Reason:** a wrong label is worse than none, and the status mark already shows a failure.
- **Context:** bands over long outputs. **Choice:** one overlay layer redrawn after xterm renders, instead of tall decorations. **Reason:** xterm hides a decoration once its marker line leaves the viewport, and extra markers slow bulk output.
- **Context:** the output comes from servers, and script in this window has full access to the computer. **Choice:** three layers for Markdown: marked escapes raw HTML, an allow-list pass over an inert document, Angular's sanitiser. Images become text. Everything else is bound as text. **Reason:** no single layer has to be perfect. DOMPurify was not among the installed packages and the allow-list is short.
- **Context:** a viewer pane is a copy and cannot be restored. **Choice:** it is not saved; the split's recovery in `tabby-core` now gives its space to the other panes. Its title never contains the command. **Reason:** titles are written to the saved session, and command lines can hold passwords.

## Russian removed (2026-12-21)

- **Context:** the owner does not want Russian in the application. **Choice:** its translation, its entry in the language list, the Russian README and Chromium's Russian resources are gone. A configuration that still says `ru-RU` falls back to the system's languages, then English. The Russian `sudo` prompt stays in `tabby-auto-sudo-password`. **Reason:** that pattern recognises what a server prints and is never shown.

## Proxy commands run outside the native SSH module (2026-12-22)

- **Context:** with `russh.SshTransport.newCommand`, a command that exits before the handshake was sometimes not noticed (a few of every ten runs of `false`), so the tab waited 20 s. Plain sockets never showed it. **Choice:** start the command with `child_process` and connect the client to it over a loopback socket that takes one connection. **Reason:** the module is a prebuilt binary, and this also gives the exit code, the error output and a process that can be stopped.
- **Risk accepted:** another program on this computer could take that one connection in the milliseconds before the client does. It would only reach the SSH server's login, and our connection would fail; the host key check is unchanged.
- The command's messages are shown in the tab without control characters and are not written to the log. It cannot ask for a passphrase; a refused login is not retried automatically.
- **Context:** `ssh` without a terminal answers a password prompt with an empty string, three times per connection; on a server with password login and fail2ban two or three clicks were enough for a ban. **Choice:** when the command is `ssh`, add `PasswordAuthentication=no` and `KbdInteractiveAuthentication=no`, unless `SSH_ASKPASS` is set. **Reason:** nobody can type there. Not `BatchMode`, which may also stop the macOS keychain from supplying a passphrase. An `ssh` started by that `ssh` (a second hop in `~/.ssh/config`) does not get these options.

## Local installs are signed with a certificate when there is one (2026-12-22)

- **Context:** macOS asked for access to the Desktop folder after every install. Its log says "Failed to match existing code requirement": with an ad hoc signature the requirement is the hash of that one build. **Choice:** `install-macos-local.sh` signs with the user's "Apple Development" certificate, if any. **Reason:** its requirement stays the same between builds. Published packages are still signed ad hoc, so the certificate and the name in it never leave the computer.

## Bars over command lines, without setup (2026-12-23)

- **Context:** the user could not tell typed commands from output; command blocks could, but stayed silent until a snippet was pasted into `~/.zshrc`. **Choice:** local zsh loads the snippet through `ZDOTDIR`, as kitty and Ghostty do. Our `.zshenv` puts the user's `ZDOTDIR` back first, so all of the user's files are read as before. **Reason:** no file of the user's is edited, and switching it off is one toggle.
- bash and PowerShell are not loaded automatically: a login bash has no such hook, and PowerShell may refuse script files.
- **Context:** servers send no marks. Earlier the rule was "prompts are never guessed". **Choice:** guess only when Enter is pressed, and only for the bar. Copying, statuses and notifications still need marks. **Reason:** a wrong guess is a tinted line, nothing more.

## Colouring plain output (2026-12-23)

- **Context:** logs and JSON should be easier to read by default. **Choice:** colour the rows on screen with xterm decorations and never rewrite the stream. **Reason:** rewriting would change what is copied, searched and recorded, and could break programs that move the cursor.
- Cells the program coloured itself are left alone, and so are full-screen programs. JSON is not re-indented in place, as that would change the number of rows; "Open rendered" does it in a pane.

## Resizable tab column (2026-12-24)

- **Context:** long tab names are cut off in the fixed 200 px column. **Choice:** `tabby-sidebar` adds a draggable edge to the column and overrides the existing `--side-tab-width` variable. **Reason:** the layout already follows that variable, so the core needs no patch.
