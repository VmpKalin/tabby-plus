# workspaces: parked tabs and named workspaces (`tabby-workspaces`)

## Decisions

### Parking needs a small core patch, not a plugin-only trick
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

### Parked tabs are stored in localStorage, next to core's `tabsRecovery`
- **Context:** parked tabs must survive a restart, and core's recovery skips anything not in `app.tabs`.
- **Choice:** key `workspacesParkedTabs` holds `{version, tabs: [{id, title, parkedAt, token}]}` where `token`
  is a full recovery token (`includeState: true`, i.e. with scrollback, as core stores for open tabs). Written
  when a tab is parked / unparked / closed, on the tab's own recovery hints, every 30 s, and once more on the
  window close request. Same gates as core: main window only, only while `recoverTabs` is on, and not while
  core is tearing the window down (`TabRecoveryService.enabled === false`).
- **Reason:** this is per-machine session state, not configuration; it may contain terminal contents, which
  must not end up in a synced `config.yaml`.

### Parked tabs come back lazily after a restart (default)
- **Choice:** after a restart a parked tab is a list entry only ("Not running - starts when unparked"); its
  shell is opened in the saved folder / its SSH connection is made when it is unparked.
  `workspaces.restoreParkedEagerly: true` starts them at launch instead.
- **Reason:** the processes are gone after a restart anyway, so starting N shells and SSH logins (possibly with
  2FA prompts) for tabs the owner put away would only cost time and prompts. Eager start also has to show each
  tab for a moment (see next item), which makes start-up flicker.

### A background tab has to be shown once before it runs anything
- **Context:** found while reading `BaseTerminalTabComponent`: a terminal creates its frontend, and only then
  its session, the first time it gets focus. Upstream has the same effect at start-up: recovered tabs other
  than the selected one do not start their shell until first visited.
- **Choice:** `services/tabStart.ts#waitUntilStarted` keeps a freshly opened tab selected until its terminals
  report `frontendReady` (3 s cap). Used when a workspace opens several tabs, for "Unpark all" on not-running
  entries, and for eager start. So opening a workspace visibly steps through its tabs once.
- **Reason:** "open the workspace and tab 3's `npm run dev` is running" is the point of the feature. Faking a
  focus event on an off-screen tab was rejected: it moves keyboard focus into a hidden terminal.

### Toolbar button is a `Command`, not a `ToolbarButtonProvider`
- **Context:** the toolbar reads its buttons once at start-up. `ToolbarButton`s are copied into `Command`s at
  that moment, so a count badge could never change.
- **Choice:** a `CommandProvider` command (`workspaces:parked-tabs`, left toolbar) whose `icon` and `label`
  are getters; the app root re-reads them on every change detection.
- **Reason:** only way to get a live badge without patching the app root. It can be hidden like any command
  through `commandBlacklist`.

### Activity of parked tabs
- **Choice:** reuse `BaseTabComponent.activity$` (terminals raise it on output; split tabs aggregate their
  panes). The flag only reports the first output, so it is lowered again 2 s after each report to get a
  "last output" time. Output in the first 1.5 s after parking is ignored (full-screen programs redraw when
  their terminal loses focus). The badge turns to the warning colour while any parked tab has unseen output.
- **Optional:** `workspaces.notifyOnParkedProcessExit` (default off) shows a desktop notification when the
  program that was running at parking time exits, via `AppService.observeTabCompletion` (1 s process polling
  per parked tab - the reason it is opt-in). Local terminals only: remote tabs expose no process.

### Workspaces reuse recovery tokens; profiles are re-resolved by id when opened
- **Choice:** a workspace is `{id, name, createdAt, updatedAt, tabs: RecoveryToken[]}` in
  `config.workspaces.saved`, tokens taken with `includeState: false`. When opening, each pane whose
  `profile.id` still exists (user or built-in profile of the same type) uses the *current* profile with the
  saved working directory; otherwise the snapshot stored in the token is used.
- **Reason:** no parallel format, split layouts come for free, and later edits to a host (address, auth,
  jump host, colours) apply to saved workspaces. The snapshot keeps a workspace usable after its profile was
  deleted.

### What is stripped from saved tokens (`model/tokens.ts#sanitizeToken`)
- `savedState` (terminal contents) and `restoreFromPTYID`;
- every property whose name looks like a credential, at any depth:
  `/pass(word|phrase|wd)|secret|credential|api[-_]?key|token|totp|^otp$/i` - this also drops such entries
  from a local profile's `env` (e.g. `GITHUB_TOKEN`);
- login `scripts` (they can type passwords).
  Kept: auth *method*, key file *paths*, host, user, port, forwards.
- **Consequence:** for a pane whose profile no longer exists, login scripts and secret-looking environment
  variables are not restored. While the profile exists nothing is lost, since the live profile is used.

### Start-up commands are an editable string per pane
- **Context:** `getCurrentProcess()` gives the *name* of the first child process of a local shell
  (`node.exe`, `tail`) - no arguments, nothing for remote shells.
- **Choice:** with "Re-run commands" ticked the name is pre-filled per local pane and the editor opens so the
  owner can write the real command line; any terminal pane (also SSH) can be given a command by hand. It is
  stored as `workspaceCommand` on the pane token and typed (followed by Enter) once the session is open and
  its output has been quiet for 400 ms (3 s after opening for shells that print nothing).
- **Reason:** honest about what can be detected; typing into the shell works the same for every shell and
  for remote sessions.

### "Already open" tracking
- **Choice:** tabs opened from a workspace are remembered in memory. Activating the workspace again (switcher
  or "Open workspace…") focuses the first of them that still exists - unparking it if it was parked. The
  "Open" button in Settings always opens another copy.
- **Reason:** per the brief; tracking is not persisted, after a restart recovered tabs are ordinary tabs.

### Default hotkeys
- `park-tab`: Ctrl-Shift-H (macOS ⌘-Shift-H), `parked-tabs`: Ctrl-Shift-J (⌘-Shift-J). `unpark-tab`,
  `save-workspace`, `open-workspace` are unbound. None of these combinations is used by upstream defaults.

## Upstream patches

| File | Change | Why no extension point |
|---|---|---|
| `tabby-core/src/services/app.service.ts` | New public `detachedTabs`, `detachTab(tab)`, `attachTab(tab, index?)`. `closeAllTabs()` also asks and destroys detached tabs. The `lastTabClosesWindow` check requires `detachedTabs` to be empty and ignores the closing of a detached tab. A destroyed tab is removed from `detachedTabs`. | Window-close and last-tab logic live in private subscribers of `AppService` and only consider `this.tabs`; a plugin can neither extend the list they use nor run before them. |
| `tabby-core/test/detachedTabs.test.mjs` (new) | 11 tests that load the real `AppService` class from source with stubbed collaborators. | - |

## Changelog

- **Park tab**: tab context menu, command palette, Ctrl-Shift-H. The tab leaves the tab bar and keeps running.
- **Parked tabs list**: toolbar button with a count badge (highlighted when a parked tab printed something),
  Ctrl-Shift-J. Shows title, host / folder, time parked, time of last output; Unpark, Close (with
  confirmation), Unpark all. "Unpark the last parked tab" and "Unpark all tabs" are also in the palette.
- Parked tabs are remembered across restarts and re-open in the same folder / reconnect when unparked
  (optionally at start-up).
- Parked tabs no longer get lost on window close: they are asked like any other tab ("process still running")
  and closed properly. "Last tab closes window" does not fire while parked tabs are running.
- Optional desktop notification when the program in a parked local tab finishes.
- **Save workspace…** / **Open workspace…**: all open tabs (or only the current one) with split layout,
  profiles, working directories and optional per-pane start-up commands, under a name.
- **Settings → Workspaces**: open, rename, edit commands, overwrite with the open tabs, delete.
- Global switcher: parked tabs (`parked`) and saved workspaces (`workspace`) are listed.

## Test plan

Not run by the agent: no GUI was started. Windows-oriented; `TABBY_CONFIG_DIRECTORY` pointed at an empty folder.

| # | Steps | Expected |
|---|---|---|
| P1 | Open 3 PowerShell tabs. In tab 2 run `ping -t 127.0.0.1`. Right-click its header → Park tab | Tab 2 disappears, a neighbour is selected, toolbar box icon shows badge `1` |
| P2 | Wait 5 s | Badge turns orange (output seen). Click it: list shows the tab, its folder, "Parked 5s", "Output 1s" |
| P3 | Click the row (or Unpark) | Tab is back as the last tab, selected, with the ping output produced while parked and still running; badge gone |
| P4 | Park with Ctrl-Shift-H, press Ctrl-Shift-J, Unpark | Same as P1-P3 from the keyboard |
| P5 | Park a split tab (2 panes), a pinned tab, and an SSH tab (lab `127.0.0.1:2201`) | All park; list shows "2 panes", `user@127.0.0.1:2201`; unparked pinned tab returns among the pinned tabs; SSH session was not disconnected |
| P6 | Park a tab running `ping -t …`; in the list click ✕ → Close | Confirmation (plus Tabby's usual question about the running process, if that warning is enabled); tab gone, `ping.exe` no longer in Task Manager |
| P7 | In a `cmd` tab start `ping -n 10 127.0.0.1 & exit` and park it | After 10 s the entry disappears from the list by itself, badge decrements, window stays open |
| P8 | Settings → Appearance → enable "Last tab closes window". Open 2 tabs, park one, close the other | Window stays open on the start page with badge `1`. Unpark, close it → window closes |
| P9 | Park the only tab (same setting on) | Window stays open |
| P10 | Park a tab running `ping -t`, close the window with ✕ | Asked about the running process of the parked tab; Cancel keeps everything; confirm closes and leaves no `ping.exe`/`conhost.exe`/shell behind |
| P11 | Park a PowerShell tab after `cd C:\Windows\Temp` and an SSH tab; quit and start again | Tab bar restored as usual; badge `2`; list says "Not running - starts when unparked". Unpark: PowerShell opens in `C:\Windows\Temp` with old scrollback, SSH reconnects |
| P12 | Set "Start parked tabs again when the app starts", restart with 2 parked tabs | Both tabs flash through the tab bar once, then are parked and running (list no longer says "Not running"); previously selected tab is selected; typing goes to the visible tab |
| P13 | Turn off "recover tabs" (Settings → Application), park a tab, restart | Nothing parked after restart |
| P14 | Enable "Notify when a process in a parked tab finishes"; park a tab running `ping -n 10 127.0.0.1` | After ~10 s a Windows notification; clicking it unparks the tab; list showed "Process finished" |
| P15 | Open a second window (New window), park a tab there, restart | Parked tab of the second window is not restored (same as its normal tabs) |
| W1 | 3 tabs: PowerShell in `C:\src`, a 2-pane split (cmd + WSL), an SSH tab. Palette → Save workspace… → name `dev`, all tabs | Toast "Workspace "dev" saved"; `config.yaml` has `workspaces.saved` with 3 tabs, no `savedState`, no `password` |
| W2 | Close all tabs. Palette → Open workspace… → dev | The 3 tabs open one after another (each shown briefly), split layout and ratios as saved, shells in the saved folders, SSH connects; first tab ends up selected |
| W3 | Open workspace… → dev again | First tab of the already open workspace is focused, nothing new opens. Park that tab and repeat: it is unparked |
| W4 | Save workspace… with "Re-run commands" while one pane runs `ping -t 127.0.0.1` | Editor opens with `PING.EXE` (name only) pre-filled for that pane; change it to `ping -t 127.0.0.1`, set `dir` for another pane, Save |
| W5 | Close all, open that workspace | Each pane types its command after its prompt appears, also in tabs that are not the selected one |
| W6 | Save workspace… with an existing name | Overwrite / Keep both / Cancel; "Keep both" creates `dev (2)` |
| W7 | Settings → Workspaces: Rename and edit commands (try an empty name and another workspace's name), Overwrite with the open tabs, Delete | Validation messages; overwrite asks first and keeps the name; delete asks first |
| W8 | Edit the profile of the SSH host (change port to another lab host), open the workspace | Pane connects with the edited profile. Delete the profile, open again: connects with the data saved in the workspace (asks for the password; it was never saved) |
| W9 | Save "Only the current tab" while a Settings tab is also open; save "All open tabs" | Current-tab workspace has 1 tab; the all-tabs toast says 1 tab could not be restored and was left out |
| W10 | Hand-edit `workspaces.saved` in `config.yaml` to garbage (`saved: 5`), restart | App starts, list is empty, no error dialog |
| S1 | With the switcher merged: open it with 2 parked tabs and 1 workspace | Rows of type Parked / Workspace; Enter on a parked row unparks and focuses, on a workspace opens or focuses it |

## Known gaps

- **Nothing here was exercised in the GUI** (agents must not launch Electron). Verified: webpack build with
  template type-checking of `tabby-workspaces` and `tabby-core`, lint, 37 unit tests of the pure logic and 11
  tests of the `AppService` patch. Unverified in a running app: everything in the test plan above; the items
  most worth a look are P10 (no leaked PTYs), P12 (eager start) and W5 (command timing).
- Start-up command detection gives a process name without arguments, only for local panes; the owner has to
  complete it. There is no "prompt is ready" signal, so a command can be typed before a slow login banner has
  finished; the remote tty buffers it, but a program that reads stdin during login could swallow it.
- A workspace captures the tab bar only; parked tabs are not part of it.
- Tabs without recovery support (Settings, Release notes…) can be parked for the session but are neither
  remembered across restarts nor saved into workspaces.
- Opening a multi-tab workspace (and eager start of parked tabs) visibly selects each tab once; see Decisions.
- After a restart the processes of parked tabs are gone like those of ordinary tabs; only folder / host and
  scrollback come back. Keeping remote processes alive is tmux's job (`tabby-tmux`).
- Parked tabs of secondary windows are not persisted (core does not persist their tabs either).
- The time a parked list entry was last written can lag by up to 30 s for the working directory if the app is
  killed rather than closed.
- `tabby-workspaces` imports `tabby-switcher` at load time (for `SwitcherSourceProvider`); if that plugin is
  disabled in Settings → Plugins, `tabby-workspaces` does not load.
- New UI strings are English only (wrapped in `translate`, no `.po` entries added).
