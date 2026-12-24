# Test plan

Manual checklist for every feature, written for Windows 11 (the primary platform), plus the automated
checks. Lab hosts and test accounts are in [`test-env/README.md`](../test-env/README.md).

## Automated checks

Node 22 must be first on `PATH` (the test runner uses `--experimental-strip-types`).

| Command | What it covers | Result on `main` (2026-12-10, macOS arm64) |
|---|---|---|
| `yarn run build` | Typings and webpack build of every package | exit 0 |
| `yarn lint` | ESLint over the repo | exit 0, no findings |
| `yarn test:unit` | ssh-config parser, known_hosts, snippet variables, switcher ranking, transfer queue, workspaces, tmux parsing, SSH errors and backoff | 549 pass, 0 fail |
| `yarn test:ssh-term` | Upstream SSH and terminal tests plus the fork's additions | 133 pass, 0 fail |
| `yarn audit` (root) | Dependency advisories | 1 critical, 108 high, 34 moderate, 4 low after the 2026-12-10 update (see "Dependency audit") |
| `yarn audit` in `app/` | Dependency advisories | 0 critical, 86 high, 44 moderate after the update |

## What was run by hand, and where

All manual runs so far were on **macOS (arm64), dev build, against the Docker lab**. **Nothing has been run
on Windows or Linux.** Rows below marked "Not run" are still open; Windows-only rows (Explorer menu,
ConPTY, WSL, Pageant, the installer) can only be closed on a Windows machine.

| # | Check | Result |
|---|---|---|
| R1 | App starts with its own name and data directory; an installed Tabby is untouched | Pass (macOS) |
| R2 | Switcher opens on Ctrl+Shift+Space, lists tabs and hosts, fuzzy query ranks the right row first, Esc closes | Pass |
| R3 | Switcher open time with 54 tabs, 75 items | Pass: 22–25 ms steady; 75–175 ms on the first opens right after creating 45 tabs |
| R4 | Unknown host key: prompt shows key type and SHA256 fingerprint; "Accept and save" appends to the known_hosts file | Pass |
| R5 | Changed host key (lab `keyonly` restarted with a rotated key): connection blocked, old and new fingerprints and file:line shown, no accept button | Pass |
| R6 | Settings → SSH lists known hosts with "Forget" | Rendered; "Forget" not clicked |
| R7 | Key login (Ed25519) to `lab-key`; password login to `lab-password` | Pass |
| R8 | Jump host: `target` through `lab-jump`, host key prompt per hop, password for the target | Pass |
| R9 | 2FA form on `lab-totp`: password round, then verification-code round | Pass |
| R10 | **2FA through the jump host** (`totp` via `lab-jump`) | Pass (`SSH_CONNECTION` shows the jump host's address) |
| R11 | Dropped connection: "Disconnected from … at … — press R to reconnect" line and red status dot | Line shown; pressing R not tried. The Reconnect button was used and works |
| R12 | Automatic reconnect with backoff | Not run in the app (unit tests and the lab script only) |
| R13 | Ports panel: add a local forward, status "Listening", traffic passes, byte counters move | Pass |
| R14 | Ports panel: forward on a port that is in use | Pass: status "Error" with "Local port 2203 is already in use by another program…" |
| R15 | Remote and dynamic forwards | Not run |
| R16 | tmux attach-on-connect (`lab-key-tmux`, session `work`); same session back after a dropped connection and Reconnect | Pass |
| R17 | tmux sessions in the switcher (`x:`) | Pass |
| R18 | tmux sessions tab: create, rename, kill | Not run |
| R19 | Park a tab, command keeps running, unpark shows its output | Pass |
| R20 | Restart: tabs restored, parked entry still listed | Pass |
| R21 | Snippet picker with groups; variable dialog with default value and `{{@host}}` filled in | Pass; sending the snippet into the terminal not checked |
| R22 | Save workspace (2 tabs); it appears in the switcher under `w:` | Pass; opening it not checked |
| R23 | SFTP browser opens from a connected tab without a second login; local and remote panes list files | Pass |
| R24 | **SFTP download of the 300 MB lab file, connection killed at 87 %, reconnect, Retry → Resume** | Pass: "Resumed at 87% (264 MB), SHA-256 verified"; local sha256 equals the server's |
| R25 | SFTP upload, upload resume, folder transfer (4000 files), chmod, rename, delete | Passed in the lab script (`tabby-sftp-plus/test/manual/lab-resume.mjs`), not in the app window. One earlier run of that script failed two steps and was not reproduced |
| R26 | Drag and drop, edit locally and upload on save | Not run |
| R27 | `tabby-plus ssh <alias>` and `tabby-plus open <path>` from a second terminal while the app runs | Pass on the packaged macOS build: `ssh lab-key` opened and connected a tab, `open <dir>` opened a terminal there and the folder is listed under `f:`. `--help` lists `ssh <target>`. (In the dev build the extra `app` argument breaks parsing; that is a dev-mode artifact) |
| R28 | Settings tabs "SSH", "SSH reconnect", "Snippets", "Workspaces" render without console errors | Pass |
| R29 | No test password or TOTP code in `config.yaml` or the app log after the runs above | Pass (0 matches) |
| R30 | Tags, note and favourite dialog; `~/.ssh/config` import (linked and copied); multi-prompt host `lab-kbdmulti`; two-hop chain to `target2`; agent and agent forwarding | Not run in the app |
| R31 | Everything Windows-specific: installer, Explorer "Open Tabby Plus here", PowerShell/cmd/WSL/Git Bash profiles, ConPTY, Pageant and the Windows OpenSSH agent, global hotkey | Not run |
| R32 | Packaging on macOS arm64 (`prepackage-plugins.mjs` + `build-macos.mjs`, signing off) | Builds `dist/tabby-plus-1.0.239-nightly.0-macos-arm64.dmg` and `.zip`. The unsigned app is killed at launch on Apple Silicon; after an ad-hoc signature on a copy (see `FORK.md`) it starts with all five fork plugins. The dmg/zip themselves contain the unsigned app |
| R34 | Side column (macOS, dev run, separate data folder): tabs listed on the left by default; `⌘-Shift-B` and the first column button collapse it to 85 px and expand it to 200 px; the terminal area grows by the same amount; `Ctrl-Tab` and a click switch tabs while collapsed; state survives a restart | Pass |
| R35 | Import (macOS): picker listed 12 shells from Terminal, VS Code and another app with folder, application and foreground program; own tabs absent; picking one opened a tab whose `pwd` was that folder; notice "claude is still running in Terminal…" shown | Pass |
| R37 | macOS Finder service, packaged build (ad-hoc signed copy, separate data folder): Settings → Application → Shell integration installed both workflows into `~/Library/Services` with the quoted path of that copy; `automator -i "<folder with spaces>"` on the installed "Open Tabby Plus here" opened a tab in the running app whose `pwd` was that folder; turning the setting off removed both workflows. Side column and import plugins present in the package | Pass (run through `automator`, not clicked in the Finder menu) |
| R38 | Import with output (macOS, dev run, stand-in `osascript` on PATH): Terminal sessions marked "with its output"; the stand-in was called with the script and `/dev/ttys003`; its text appeared dimmed above the new prompt with the separator line; an OSC title sequence in it was printed as text and did not change the title | Pass with stand-in; **real Terminal read not run** |
| R39 | Application menu and hints (macOS, dev run): menu bar read back from Electron has Shell, Edit, View, Tabs, Tools with the bindings from the config; choosing "New tab" and "Collapse or expand the terminal list" in it opened a tab and expanded the column; tooltips read "… (⌘⇧B)" etc.; a config with the three hotkeys saved empty got `⌘⇧O`, `⌘⇧Y`, `⌘⇧M` once; `⌘⇧O` opened the import picker | Pass (menu items invoked programmatically, not by mouse or real keys) |
| R40 | Dead link (macOS, dev run, lab host `lab-key` frozen with `docker pause` while connected): tab printed "connection lost" and "press R to reconnect" about 20 s later (polled every 2 s) | Pass |
| R41 | Servers panel (macOS, dev run): `⌘⇧L` opened it; `~/.ssh/config`, an Ansible INI inventory, an SSH config, a plain list and a missing file were listed as expected; filter and Enter; `lab-key` by key, `target` through a ProxyJump from the inventory; availability check on lab hosts (open, closed, behind a jump host); edits and a file that appeared showed up within 3 s; per-file key saved through the form; same file refused twice; server found in the switcher; no inventory password in config or user data | Pass; **file picker, drag and drop, the remove dialog, Windows and Linux not run** |
| R42 | Private key with `.pub` while the agent holds another key (macOS, lab host `lab-key`): failed with "Inconsistent" before the fix, connects after it | Pass |
| R36 | Side column and import on Windows and Linux | **Not run** |
| R33 | Windows installer, Linux AppImage/deb | **Not built**: native modules must be compiled on the target OS |

## Dependency audit

Triaged on 2026-12-10. Before: root 8 critical / 172 high / 75 moderate / 12 low; `app/` 1 critical / 125 high / 82 moderate.

**Updated** (lockfile re-resolution inside the existing version ranges, plus one pin change; build, lint,
both test suites and an app start were re-run afterwards):

| Package | From → to | Where it runs |
|---|---|---|
| `electron` | 43.7.0 → 43.9.2 | the app itself |
| `shell-quote` | 1.10.0 → 1.12.0 | the app (command-line editor, paste quoting, `proxyCommand`, URL handler) |
| `js-yaml` (`app/`, `tabby-core`) | 4.1.0 → 4.3.3 (pin changed in `app/package.json`) | the app (config file) |
| `cross-spawn` | 7.0.6 → 7.1.2, 6.0.6 → 6.0.10 | build tools |
| `undici`, `ws`, `brace-expansion`, `minimatch`, `source-map-js`, `fast-uri`, `terser`, `@babel/core`, `tmp` 0.2.x, `ip-address` | latest patch in range | build tools; `brace-expansion`/`minimatch` also inside `@npmcli/arborist` in the app |

**Still reported, with reason:**

| Package | Severity | Ships in the app? | Why it is still there |
|---|---|---|---|
| `@angular/core`, `compiler`, `common` 15 | high / moderate | yes | No fix exists for Angular 15; the fix is a major Angular upgrade (upstream's decision). The advisories are about server-side rendering, `HttpTransferCache`, the HTTP client's XSRF handling and binding untrusted data into templates; the app has no SSR and its templates come from its own source. Judged by reading the advisory titles, not verified one by one. |
| `tar` 7 through `@npmcli/arborist` | high | yes (plugin manager unpacks npm packages) | Fixed only in `tar` 8, which `@npmcli/arborist` 9 does not accept. Exposure: installing a malicious plugin package, which can run code anyway. |
| `tar` 7 through `electron-builder`, `@electron/rebuild` | high | no | Same; packaging tools only. |
| `loader-utils` 0.2.17, `json5` through `pug-html-loader` | critical / high | no | `pug-html-loader` 1.1.5 is the last release and pins the old loader. Runs only during the webpack build on the project's own files. |
| `electron-updater` 5, `builder-util-runtime` | high | yes, unused | Auto-update is disabled in the fork. Must be upgraded to 6.x before an update feed is ever turned on. |
| `minimatch`, `glob` through eslint, typedoc, electron-builder, patch-package | high / moderate | no (lint and build) | Fixed only in newer majors of the parent tools. |
| `tmp` 0.0.33 through `patch-package` 6 | high | no | Needs `patch-package` 8 at the root. |
| `@sentry/browser`, `cookie` through `@sentry/electron` 2 | moderate / low | yes, inactive | Sentry is initialised only when `TABBY_PLUS_SENTRY_DSN` is set. |
| `uuid` through `electron-promise-ipc` | moderate | yes | The affected call form (`buf` argument) is in a code path not checked here. |

# Checklist by area

Steps are written for Windows; use the lab from `test-env/` for SSH rows. Record the result next to each
row when running it.

## Switcher, host metadata, CLI (`tabby-switcher`)

| # | Steps | Expected |
|---|---|---|
| 1 | Open 5+ tabs (PowerShell, cmd, WSL, two SSH). Press Ctrl-Shift-Space | Modal with a search box; rows have a coloured type badge. Favourites first, then open tabs by last activity; the tab you were in is the last of the open ones |
| 2 | Type part of another tab's title, Enter | That tab is selected and its terminal has the keyboard focus |
| 3 | Split a tab into 3 panes, focus another tab, open switcher, type something from a pane's title, Enter | The split tab is selected and that pane is focused |
| 4 | In an SSH tab on a shell that reports cwd (OSC 7/1337), `cd /var/log`, open switcher | The row shows `user@host` and `/var/log` (after at most a moment) |
| 5 | In PowerShell run `ping -t 127.0.0.1`, open switcher | The row's detail shows the process name; time says "now" |
| 6 | Leave a tab idle for 3+ minutes, open switcher | Its time reads "3m ago" |
| 7 | Type `h:` | Only saved profiles, incl. built-in shells and `(.ssh/config)` hosts |
| 8 | Type a host's user name, its port, a group name | The host is found each time |
| 9 | Select a host row, Ctrl-E. Enter tags `prod, db`, a two-line note, tick Favourite, Save | Row shows a star and `#prod · #db · <first note line>`. Search `prod`, and a word from line 2 of the note: found |
| 10 | Restart the app, open switcher with empty query | The favourite is the first row. In `config.yaml` the profile has `tags`, `notes`, `favorite` |
| 11 | Repeat 9 on a `(.ssh/config)` host | Works; stored under `switcher.profileMeta` in `config.yaml` |
| 12 | Ctrl-D on a host row twice | Star appears, then disappears |
| 13 | Enter on a host that has an open tab | Switches to that tab. Ctrl-Enter instead: a second tab opens |
| 14 | Enter on a host without a tab | Connects in a new tab |
| 15 | Close an SSH tab, open switcher with empty query | That host is listed under the open tabs, before never-used hosts, with its time |
| 16 | In PowerShell `cd C:\Windows\System32` (profile must report cwd; otherwise use WSL/Git Bash), wait a moment, type `f:` | `System32` row with the full path. Enter opens a new terminal there |
| 17 | Delete a folder that is in the recent list, pick it | Error toast "Folder no longer exists", entry is gone next time |
| 18 | Open 50+ tabs (a workspace or a script). Enable debug logging, press the hotkey | Console: `[switcher] Opened in N ms with M items`, N < 100 |
| 19 | Settings → Hotkeys, search "Switcher", rebind | New binding opens it |
| 20 | Right-click the tab header of an SSH profile tab | "Tags, note & favourite…" present and opens the dialog |
| 21 | With the app running: `tabby-plus ssh <alias from ~/.ssh/config>` in another terminal | New tab connects to it; window comes to front |
| 22 | `tabby-plus ssh "<exact profile name>"`, `tabby-plus ssh user@127.0.0.1:2202` (lab) | Profile opens; quick connect opens |
| 23 | `tabby-plus ssh nosuchalias` | Error toast naming the alias; no tab |
| 24 | `start tabby-plus://ssh?target=<alias>` | Same as 21 |
| 25 | `tabby-plus --help` | Lists `ssh <target>` |
| 26 | Linux: follow `extras/linux/README.md` for your file manager, right-click a folder | Entry present; opens a tab in that folder in the running window |

## Parked tabs and workspaces (`tabby-workspaces`)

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

## Snippets (`tabby-snippets`)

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

## tmux (`tabby-tmux`)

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

## SFTP browser (`tabby-sftp-plus`)

Manual, on Windows 11, against the lab host `lab-password` (127.0.0.1:2202).

| # | Step | Expected |
| --- | --- | --- |
| 1 | Connect to `lab-password`, click the SFTP Plus toolbar button (folder-tree icon) | A tab "SFTP: ..." opens next to the SSH tab with no password prompt; left pane shows the Windows user profile, right pane `/home/test` |
| 2 | Click the button again from the same SSH tab | The existing SFTP tab is focused, no duplicate |
| 3 | Click the button while a non-SSH tab is focused | A notice, no tab |
| 4 | In the local pane press Backspace until the top | Drive list (`C:\` ...); Enter on a drive opens it |
| 5 | Click the pencil, type `C:\Windows\System32`, Enter | Pane navigates; a wrong path shows a readable error and stays where it was |
| 6 | Remote pane: open `files/many` | 4000 files listed without lag; scrolling is smooth |
| 7 | Click the Size and Modified headers twice each | Sort toggles ascending / descending, folders stay first |
| 8 | Ctrl+F (or the funnel), type `39` | Only matching names; status bar shows how many are hidden; Esc clears |
| 9 | Click, Ctrl+click, Shift+click, Ctrl+A, Shift+arrows | Selection behaves like Explorer; status bar shows count and size |
| 10 | Toggle the eye icon | Dotfiles appear / disappear in both panes |
| 11 | Check a symlink in the remote home (create one with `ln -s files l` first) | Link icon and target shown; Enter follows a directory link |
| 12 | Select `files/large.bin`, press F5 | Job appears in the queue with progress, speed, ETA; file lands in the local folder and no `.part` is left |
| 13 | During a large download click the job's cancel button, then retry | `.part` stays after cancel; dialog offers Resume; the note says "Resumed at N%" and "SHA-256 verified" |
| 14 | During a large upload disable the network adapter for a few seconds or kill the lab connection | Job fails with "The connection was lost", remote pane shows the reconnect hint, nothing crashes |
| 15 | Press Reconnect in the SFTP tab (the SSH tab reconnects and may ask for the password there), then retry the failed job | Remote pane comes back, waiting jobs continue, the upload resumes from the remote `.part` and completes |
| 16 | Download the folder `files/many` (F5 on the folder) | 4000 jobs, 2 active at a time; UI stays responsive; totals count down |
| 17 | Change "Parallel" to 4 during test 16 | Four jobs active |
| 18 | Cancel all, retry all, clear finished | Counters and list follow |
| 19 | Upload a file that already exists | Conflict dialog; test overwrite, skip, rename (`name (1)`), and "apply to all" with several files |
| 20 | Drag files from the local pane to the remote pane and back | Transfers are queued into the directory (or folder row) under the cursor |
| 21 | Drag files and a folder from Explorer onto the remote pane | They upload into the shown directory |
| 22 | Remote: F7, type a name; F2 on it; Del | Folder is created, renamed, and deleted after a confirmation that lists it |
| 23 | Remote: delete a folder with nested content | Everything is removed, no "directory not empty" failure |
| 24 | Remote: right-click a file, Permissions, tick boxes and type an octal value | Both views stay in sync; Apply changes the mode column |
| 25 | Remote: Permissions on a folder with "apply to everything inside" | All children change; a failure names the path |
| 26 | Local: Del on a file | One confirmation, the file is in the Recycle Bin |
| 27 | Remote: right-click a text file, Edit locally; change and save it in the editor twice | Each save uploads through the queue; the remote mode is unchanged |
| 28 | Close the SFTP tab while transfers are running | Confirmation; after closing, the edit temp folders under `%TEMP%` are gone |
| 29 | Close the SSH tab while the SFTP tab is open | The SFTP tab keeps working on the same connection until it is closed; after a connection loss it offers only Close |
| 30 | Open `/root` on the remote side | "Permission denied" style message, pane stays usable |
| 31 | Built-in SFTP panel of the SSH tab: delete a folder with files | Succeeds (upstream patch) |
| 32 | Bind a key to "SFTP Plus" in Settings, Hotkeys, press it in an SSH tab | The SFTP tab opens |

Automated:
- `yarn test:unit` (includes `tabby-sftp-plus/test/*.test.ts`: queue, conflict, expand, engine with fakes, paths, listing, selection, virtual scroll, errors, recursive delete / chmod).
- `ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron tabby-sftp-plus/test/manual/lab-resume.mjs` with the lab running: real 300 MB resume in both directions, dropped connection, no-shell fallback, mode kept on overwrite, 4000-file folder download.

## known_hosts and ssh-config import

Lab: `test-env/README.md`. Windows paths shown; on macOS/Linux use `~/.ssh/...`. For a clean slate set Settings → SSH → "Known hosts file" to e.g. `C:\Temp\kh-test` (or delete the lab lines from `%USERPROFILE%\.ssh\known_hosts`).

| # | Steps | Expected |
|---|---|---|
| K1 | Known hosts file empty/missing. Connect to `lab-key` (127.0.0.1:2203) | Dialog "Host key verification": host `127.0.0.1:2203`, badge `ssh-ed25519`, fingerprint `SHA256:VeZewOs2eSWMEedUK517a88d0lKb8LBnY1TIaxA4YJQ`. Buttons: Accept and save / Accept once / Cancel |
| K2 | In K1 press **Cancel** | Exactly one dialog (no second one from the retry). Terminal shows "Host key rejected" and then "The host key was rejected a moment ago…". No file written |
| K3 | Reconnect, press **Accept once** | Connects. File unchanged. Reconnect after 30 s → prompted again |
| K4 | Reconnect, press **Accept and save** | Connects; terminal shows "Host key saved to …". The file (and `.ssh` if it was missing) exists and ends with `[127.0.0.1]:2203 ssh-ed25519 AAAA…`. `ssh-keygen -F "[127.0.0.1]:2203" -f <file>` finds it. Earlier content of the file is byte-identical (compare with a copy taken before) |
| K5 | Reconnect | No dialog |
| K6 | `KEYONLY_HOSTKEY=keyonly_rotated docker compose -f test-env/docker-compose.yml up -d keyonly`, reconnect | Dialog "Connection blocked", red "REMOTE HOST IDENTIFICATION HAS CHANGED": expected `SHA256:VeZe…YJQ` with `<file>:<line>`, received `SHA256:ez7fI/WuxllOGTjtB9bWCU8jItY6oJuHt1J3BPzql4s`. **Only** "Open known hosts settings" and "Close". Shown once per attempt. Terminal has the warning in red. Not connected. File unchanged |
| K7 | In K6 press "Open known hosts settings" | Settings → SSH opens; nothing was changed; reconnecting is still blocked |
| K8 | Settings → SSH → Known hosts: filter `2203`, **Forget** the entry, confirm | Confirmation shows the fingerprint. Entry disappears; `known_hosts.old` holds the previous content; other lines untouched |
| K9 | Reconnect | Normal unknown-host prompt (K1) with the rotated fingerprint. Accept and save → connects |
| K10 | Restore: `docker compose -f test-env/docker-compose.yml up -d keyonly`; reconnect | Blocked again (now the original key is the "changed" one). Forget + accept to clean up |
| K11 | Turn "Verify host keys when connecting" off, repeat K6 state | Connects, but the terminal shows the red CHANGED warning with the expected fingerprint and an error notification appears. Settings page shows the "verification is turned off" banner. Nothing saved. Turn the option back on |
| K12 | Turn on "Hash host names in new entries", forget the lab entry, connect, Accept and save | New line starts with `\|1\|`; `ssh-keygen -F "[127.0.0.1]:2203" -f <file>` finds it; reconnect is silent. In the list the entry shows "(hashed host name)" and is found by typing `127.0.0.1:2203` in the filter |
| K13 | Add by hand `[127.0.0.1]:2203 ssh-rsa <any valid RSA public key>` as the only line for that host; connect | Yellow warning prompt "already known, but not with this type of key", lists `ssh-rsa` with fingerprint and `file:line` |
| K14 | Add `@revoked * ssh-ed25519 <key from test-env/hostkeys/keyonly.pub>`; connect (also with verification off) | "Connection blocked … revoked", only settings/close buttons |
| K15 | Jump chain: connect to `target2` (via `lab-jump` → `jump2`) with an empty file | Three prompts in order, for `127.0.0.1:2201`, `jump2`, `target2` — the real names, not `127.0.0.1:<random port>`. After saving, the file has `[127.0.0.1]:2201`, `jump2`, `target2` lines |
| K16 | Upgrade path: put an entry into `config.yaml` → `ssh.knownHosts` (`{host: 127.0.0.1, port: 2202, type: ssh-ed25519, digest: "D+QrA3TiLg9tJ19/cFGMi4E0a513B2D6tHRZ7f0OF/I="}`), file has no line for it; connect to `lab-password` | No prompt; afterwards the file contains `[127.0.0.1]:2202 ssh-ed25519 …`. The list shows the entry twice (file and "saved by Tabby") |
| K17 | Open 3 tabs to an unknown host at the same time (e.g. restore a workspace) | One dialog; the answer applies to all three |
| K18 | Windows: delete `%USERPROFILE%\.ssh` entirely, connect, Accept and save | Folder and file are created; `ssh -p 2203 keyuser@127.0.0.1` from PowerShell does not ask about the host key |
| I1 | Copy `test-env/ssh_config` to `%USERPROFILE%\.ssh\config` (adjust key paths). Open the profile list | Group "Imported from .ssh/config" has `lab-jump`, `lab-password`, `lab-key*`, `lab-totp`, `lab-kbdmulti`, `target`, `jump2`, `target2`; no `lab-*` entry |
| I2 | Connect to `target2` from the imported profile | Goes through `lab-jump` and `jump2` |
| I3 | Add `Host viaspec` / `HostName target` / `User dev` / `ProxyJump jumper@lab-jump:2201` and reopen the list | New `viaspec` plus `jumper@lab-jump:2201 (.ssh/config jump)` (host 127.0.0.1, port 2201, key from the `lab-jump` block); connecting to `viaspec` works |
| I4 | Change `Port` of `lab-key` in the file, reopen the list (no restart) | The linked profile shows the new port; no duplicate |
| I5 | Settings → SSH → Hosts from ~/.ssh/config → "Copy to my profiles" on `target2` | Notification "3 created…". Profiles `target2`, `jump2`, `lab-jump` appear in a user group "Imported from .ssh/config", editable, chained to each other. Row shows "copied" |
| I6 | Edit the copy `lab-jump` (change user), change `Port` of `lab-jump` in the file, press "Update copy" | Port follows the file, the edited user is kept. Pressing again: "0 created, 0 updated, … already up to date" |
| I7 | "Copy all imported hosts" twice | Second time creates nothing |
| I8 | Set import to **Off** | Linked profiles disappear; copies and manual profiles stay and still connect |
| I9 | Edit a manual SSH profile → Connection → Jump host | Imported hosts are offered |
| I10 | Put `Match exec "calc.exe"` + `User x` into the config, reopen the list | Calculator does not start; other hosts still listed; devtools console has the "Match … not supported" warning |

## SSH errors, reconnect, port forwards, 2FA form

Lab: `docker compose -f test-env/docker-compose.yml up -d` (accounts in `test-env/README.md`).

| # | Steps | Expected |
|---|---|---|
| 1 | Profile to `127.0.0.1:1` | One red line "Connection refused by 127.0.0.1:1", hint line, raw text line; then "Could not connect to 127.0.0.1 — press R to retry". No second attempt |
| 2 | Profile to `no-such-host.invalid` | "Could not find host no-such-host.invalid" |
| 3 | Profile to a firewalled address (e.g. `10.255.255.1`) | After 20 s: "Connection to 10.255.255.1 timed out after 20 s" |
| 4 | `lab-password`, type a wrong password | One prompt, "Authentication failed for test@127.0.0.1:2202", hint "Tried: password. The server accepts: password." |
| 5 | Save the right password for `lab-password`; stop the container; connect; start it; press R | Step 2 shows "refused"; after R it connects with the saved password (it was not deleted) |
| 6 | Change the saved password server-side (or save a wrong one), connect | "Using saved password", then a password prompt; saved password is replaced after success |
| 7 | New host, leave the host key prompt open for 60 s, accept | Connects (no timeout) |
| 8 | Reject the host key | One line "Host key of … was not accepted — connection aborted", one prompt only |
| 9 | `lab-key` with key path pointing to a missing file / the `.pub` file / `id_ed25519_passphrase` with a wrong passphrase | Readable yellow lines; passphrase is asked again |
| 10 | `target` via `lab-jump`, with the jump host container stopped | `Jump host "lab-jump": connection refused by …` |
| 11 | `target` via `lab-jump` with the target's host name misspelled | `Jump host "lab-jump": the jump host could not connect to …` |
| 12 | `lab-password`, behaviour "Reconnect": `docker network disconnect test-env_front test-env-password-1`, wait for keepalive | "connection lost", then "Disconnected from 127.0.0.1 at HH:MM — reconnecting in N s (attempt 1)…", countdown updates on one line, attempts 1 s, 2 s, 4 s … |
| 13 | During 12: press Ctrl+C | "… — press R to reconnect", no further attempts; R reconnects after `docker network connect …` |
| 14 | During 12: reconnect the network | Tab reconnects by itself, scrollback kept |
| 15 | Behaviour "Reconnect": type `exit` | "Session on 127.0.0.1 ended at HH:MM — press R to reconnect", no automatic reconnect |
| 16 | Default behaviour, Settings → SSH reconnect → enable; `docker compose restart password` | Automatic reconnect as in 12 |
| 17 | Close a tab during the countdown | Nothing happens afterwards (no error in the dev console) |
| 18 | Two tabs on the same host (connection reuse on), restart the container | Both reconnect, at slightly different times |
| 19 | Ports → add Local 127.0.0.1:18080 → 127.0.0.1:22; `ssh -p 18080 x@127.0.0.1` from Windows | Row "Listening", 1 connection, byte counters grow |
| 20 | Press Stop on that row | The `ssh` client is disconnected; row "Stopped"; Start works again |
| 21 | Add a Local forward on a port in use (e.g. 135 or 445 on Windows) | Row "Error": "Local port 445 is already in use by another program…" |
| 22 | Add Remote 127.0.0.1:0 → 127.0.0.1:3000 | Row shows the server-chosen port |
| 23 | With 19 active: restart the container, let the tab reconnect | "Restored port forward …", row is listening again |
| 24 | `lab-kbdmulti` (`multi-pass`, `123456`, then `yes`) | Round 1: one form with two fields (second visible), Enter moves to field 2 and then submits; round 2: one field. "Save password" only in round 1 |
| 25 | `lab-kbdmulti`, press Cancel (or Esc) | "Authentication for … was cancelled", no further prompts |
| 26 | `lab-totp` with "Save password" ticked in the password round | Next connect: "Using saved password", only "Verification code" is asked, without a save checkbox |
| 27 | `lab-totp`, saved password, wrong code | Fails; the saved password is still there on the next connect |
| 28 | Telnet/serial profile with behaviour "Reconnect", peer down | Backoff countdown instead of a tight reconnect loop |

Automated: `yarn test:ssh-term` (errors, timeout, forward state, counters, keyboard-interactive rules), `yarn test:unit` (backoff), and against the running lab without a window:
`ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron tabby-ssh/test/lab/run.mjs session-scenarios.mjs` and `… run.mjs tab-scenarios.mjs`.

## Environments, blocks, tunnels, triggers, quick select, session log

Not yet run. Lab as above.

| # | Steps | Expected |
|---|---|---|
| N1 | Start the application after the update | It starts; Settings shows Environments, Command blocks, Tunnels, Triggers, Quick select, Session log |
| N2 | Environments → "Add the usual rules"; open a profile with `prod` in its name | Tab is red, pane shows `PROD` |
| N3 | In that tab type `rm -rf /tmp/x` and Enter | Dialog names host and command, focus on Cancel; Cancel leaves the line at the prompt, unsent |
| N4 | Same tab: Up-arrow to a dangerous command, Enter | Dialog shows the line from the screen |
| N5 | Workspace with a start-up command on a production profile, opened in the background | The question appears before the command runs |
| N6 | Paste the bash/zsh snippet from Settings → Command blocks, new shell, run `true`, `false`, `sleep 20` | Green, red marks; duration on the third; "jump to previous prompt" works; "copy last output" gives the output only |
| N7 | `sleep 20` and switch to another tab | Notification with status and duration; click focuses the tab |
| N8 | Tunnel: local 15432 → `127.0.0.1:22` on `lab-password`, switch on | Password prompt, then On; `nc localhost 15432` shows an SSH banner; switch off closes the port |
| N9 | Same tunnel with the port taken by another program | Error naming the port, state stays off |
| N10 | Tunnel to a host whose key changed (lab: `KEYONLY_HOSTKEY=keyonly_rotated`, see `test-env/README.md`), verification on and off | Refused both times, no login attempt |
| N11 | Enable the `error` trigger, `echo error` | Line highlighted; with the tab in the background a notification, once per 10 s |
| N12 | `Ctrl-Shift-G` with URLs and paths on screen | Labels over them; a label copies; Shift-label pastes at the prompt without Enter; Esc cancels; keys do not reach the shell |
| N13 | Session log: record as text, run `echo hi`, type a password at `sudo -k; sudo true`, stop | REC badge while recording; file is 0600, has `hi`, does not have the password |
| N14 | Close the window while recording | The log ends with the last output and the "stopped" line |
| N15 | With shell integration: `cat README.md`, `curl -s` of a JSON address, `git diff`, `docker ps`, `ls` | Bands and labels `MD`, `JSON`, `DIFF`, `TABLE`; `ls` has none |
| N16 | Click a label, then the label of another block | A pane opens on the right; the second click reuses it; the close-pane key closes it |
| N17 | Restart with the viewer open | The terminal comes back over the full width, without an empty area |
| N18 | New local zsh tab without the snippet in `~/.zshrc`: `ls`, `ls /nope` | A blue bar over the first command line, a red one over the second; own prompt, aliases and history work as before |
| N19 | `ssh` to a server without the snippet, run two commands | A bar over each command line |
| N20 | `cat` a log file and a one-line JSON, `ls --color`, then `vim` | Levels, times and JSON coloured; the colours of `ls` as before; nothing coloured in `vim` |
| N21 | Context menu → Command blocks → Colour plain output, twice | Colours go away in all terminals, then come back; copied text is the same both times |
| N22 | Split a tab, click each pane, drag the divider, close one pane | The frame follows the active pane; the line turns to the accent colour under the mouse; no frame with one pane left |
| N23 | Drag the inner edge of the tab column, collapse and expand it, restart, double-click the edge; the same with the tabs on the right | Terminals resize with it; the width survives collapsing and a restart; the double click brings the standard width back |
