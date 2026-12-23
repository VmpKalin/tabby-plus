# Known issues and gaps

Collected from the work on each area. See [`TEST_PLAN.md`](TEST_PLAN.md) for what has and has not been run.

## General

- Nothing has been run on Windows or Linux yet; packages are built on GitHub but nobody has installed them.
- The vault uses PBKDF2-SHA512 (100k rounds, 8-byte salt) and AES-256-CBC without a MAC. Not changed; the proposal is in `FEATURE_AUDIT.md` under "Security".
- `yarn audit` still reports advisories that need major upgrades (Angular 15, `tar` 7 inside `@npmcli/arborist`, `electron-updater` 5, `pug-html-loader`); see "Dependency audit" in `TEST_PLAN.md`. `electron-updater` must be upgraded before auto-update is enabled.
- Unsigned macOS builds need an ad-hoc signature on Apple Silicon (`FORK.md`).
- `patch-package` reports that upstream's `ansi-color` patch no longer applies (0.2.2 installed, patch is for 0.2.1); the install still succeeds.
- New UI strings are English only.
- The application icon and the logo on the About and start pages are still Tabby's.
- The translations that name the application keep their wording around the name: in some languages the grammar around "Tabby Plus" may read a little off (the name was one word before).

## By area

### Application menu

- macOS only (Windows and Linux windows have no menu bar).
- Key bindings of several strokes and bindings without a modifier are listed without a shortcut; a combination used by two actions is shown on the first only.
- Whether a key press that is also a menu shortcut could run its action twice was not observable in automated tests; a 400 ms guard is in place. Report it if an action fires twice.

### Servers from host files (`tabby-hosts`)

- Ansible: `group_vars`/`host_vars` folders, dynamic inventories, templates and `ProxyCommand` in the SSH arguments are not evaluated; such servers are listed under "Skipped or not understood" or need the per-file defaults.
- A server in several inventory groups is listed once, under its most specific group; the filter finds it by all of them.
- If the agent holds the key but refuses to sign (a declined confirmation), the connection attempt still fails without trying the key file.
- Panel texts are English only.

### Terminal list in a side column, import (`tabby-sidebar`, `tabby-import`)

- macOS "Open Tabby Plus here" is only offered in a packaged build, not in `yarn start`. It was verified by running the installed workflow with `automator`, not by clicking it in Finder. After turning it on, macOS may need the service enabled under System Settings → Keyboard → Keyboard Shortcuts → Services. The workflow names the application's path; after moving the application, start it once and the path is refreshed.
- Parked tabs are not shown in the column; they are in the parked-tabs list and the switcher.
- Import of output works for macOS Terminal.app only, as plain text without colours; an alternate-screen program (vim, htop) leaves whatever Terminal keeps in its buffer. The real AppleScript call was not run during testing (it raises a macOS permission prompt); the app was tested with a stand-in for `osascript`. Command history for the Up arrow is whatever the shell has already written to its history file; zsh writes it immediately only with `setopt INC_APPEND_HISTORY` or `SHARE_HISTORY`.
- Import opens the same shell in the same folder. The running program, its output history and the shell's variables stay in the other application.
- Import on Windows and Linux is covered by unit tests on canned process lists only; it has not been run there. On Windows shells are recognised only below known terminal hosts (Windows Terminal, Explorer-launched consoles, VS Code, ConEmu, Alacritty, WezTerm, mintty, Hyper).
- A second running copy of Tabby Plus is listed as another application (in a development run under the name "Electron").

### Switcher, host metadata, CLI (`tabby-switcher`)

- Not run in the GUI: per the common rules the Electron app was not launched. The modal, the tab
  tracker, focus handling and the CLI handler are verified by the webpack/Angular template type-check
  only. Pure logic (ranking, target resolution, folder list, metadata) has unit tests.
- The 100 ms open time is measured in the app (debug log) but was not measured here; only ranking was
  (5 000 items: 7–22 ms per query in Node).
- Working directory on Windows: `cmd`/PowerShell do not change their process cwd, so Tabby only knows it
  when the shell reports it (OSC 7 / 1337 / 9;9). Without that, such tabs have no cwd in the switcher
  and add no recent folders. Same for SSH tabs. This is upstream behaviour.
- Running command is only known for local tabs (upstream `getCurrentProcess`); SSH rows show none.
- No matched-letter highlighting in rows.
- No UI to remove a single recent folder (they age out at 30, or vanish when the folder is gone) and
  no settings page: `switcher.recentFoldersLimit` is config-file only.
- Relative times are English short forms ("3m ago") and are not translated; new UI strings go through
  `translate` but no locale files were updated.
- "Tags, note & favourite…" is not in the Settings → Profiles list or the profile selector (no
  extension point there).
- `tabby-plus ssh` takes a target only, no `-p`/`-l`/`-i` options; use `user@host:port`.
- Linux file-manager entries were written from the file managers' documentation and not tried on a
  Linux desktop; the Nautilus script was run with a stub binary only.
- Metadata of an imported profile stays in `switcher.profileMeta` after the host is removed from
  `~/.ssh/config` (harmless, a few bytes).

### Parked tabs and workspaces (`tabby-workspaces`)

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

### Snippets (`tabby-snippets`)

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

### tmux (`tabby-tmux`)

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

### SFTP browser (`tabby-sftp-plus`)

- The plugin has not been run inside the real Tabby window and not on Windows. Pane, queue panel and the three dialogs were exercised in a throw-away browser harness with an in-memory file system; the tab component, the command / toolbar / hotkey wiring, OS drop, trash, edit-locally and reconnect have only been compiled, linted and template-checked (strict AOT pass with stubs).
- Download resume needs a shell with `tail` and `head` on the server; otherwise a retry starts from zero. Pure-SFTP resume needs seek support in russh.
- Only this plugin's `.part` files are resumed.
- Windows "hidden" attribute is not read; only names starting with a dot count as hidden.
- OS drops are accepted on the remote pane only; dragging out to the OS is not implemented.
- Pause is for the whole queue; a single job can be cancelled and retried (which resumes) but not paused.
- Total speed and ETA come from the active jobs, so with thousands of tiny files they are often blank.
- Symlinks are resolved for at most 500 links per directory; beyond that they show as links without a known type.
- The checksum mode has no settings UI.
- The delete dialog puts focus on the Delete button.
- Remote modes rely on a private field of tabby-ssh's SFTP wrapper (fallback: modes read as 0, chmod dialog starts empty).
- No translations were added for the new strings; they go through `translate` and show in English.

### known_hosts and ssh-config import

- **GUI not exercised by me.** Verified: pure logic by unit tests; the real key bytes from `russh` against files written by `ssh-keyscan`/`ssh-keygen -H`, and files written by this code against the system `ssh`/`ssh-keygen` (original and rotated lab key); both packages build (templates type-checked). The dialog, settings page and the end-to-end retry behaviour are covered only by the test plan above.
- The multiplex retry still happens for a host key rejection (I may not edit `sshTab.component.ts`): the terminal shows the rejection twice and the final error is russh's raw `UnknownKey`. The owner of `sshTab` should skip the retry for a host-key rejection and map `UnknownKey` to a readable message.
- Known key types are not preferred during key exchange (needs a change in `SSHSession.start()`), so `new-key-type` prompts can appear for legitimate servers whose `known_hosts` entry is of another type than the one russh negotiates.
- No `HostKeyAlias`, `CheckHostIP`, `KnownHostsCommand`, `UpdateHostKeys`, per-host `UserKnownHostsFile`/`StrictHostKeyChecking`, host certificates (`@cert-authority`).
- "Forget" removes one line; a line listing several hosts (`a,b,1.2.3.4 key`) is removed for all of them (the confirmation shows the full host field).
- The known-hosts list shows the first 100 matches; the rest is reachable through the filter.
- `Match` blocks other than `all`/`originalhost` are skipped. `CanonicalizeHostName`, `${ENV}` in paths, `Include` relative to `/etc/ssh`, unix-socket forwards and remote dynamic forwards are not imported.
- Host patterns are matched case-sensitively against the alias, as OpenSSH does for the name typed on the command line.
- `ssh.configImport` has no automatic "copy" mode: copying is an explicit action, and removing a host from the file does not delete its copy.
- Import warnings go to the devtools console only.

### SSH errors, reconnect, port forwards, 2FA form

- Not run in the GUI (not allowed for this branch): the Angular templates (2FA form, Ports panel, settings tab) were never rendered. The plugin build is JIT, so it does not type-check templates either: every binding was checked by hand against its component (inputs/outputs, pipes, `ngModel` + `name` inside the form), which catches wrong names but not layout or focus behaviour; the tab state machine was exercised headlessly on a stand-in base class, the session code against the lab. Rows 1–28 above are for the integrated GUI pass. Nothing was run on Windows; Windows error texts in the mapping come from the Winsock error table, not from a capture.
- PuTTY `.ppk` samples were not captured empirically (no PuTTYgen on the build machine); `Ppk(Encrypted)` / `Ppk(IncorrectMac)` are taken from the existing code, `Ppk(IncorrectMac)` was reproduced with a malformed file.
- A connect that timed out cannot be aborted in the native module: the socket stays until the OS or the server gives up (if it still completes, the connection is closed immediately).
- Several tabs that reconnect at the same moment each open their own connection instead of sharing the first one (upstream has the same race on start-up); jitter spreads them, and prompts may appear once per tab.
- Friendly messages and the status line hints from the pure modules are English only; the status line itself goes through `translate` but the new strings have no translations yet.
- Per-profile overrides of the backoff numbers are not exposed; `ssh.reconnect.*` is global.
- The remote-forward "address already in use on the server" case cannot be told apart from "not permitted": the server only answers `RequestDenied`, so the hint lists the possible causes.

### Environments, blocks, tunnels, triggers, quick select, session log

- None of the six plugins has been run in the application: dialogs, badges, marks, the label overlay and the settings pages were checked by reading templates against components, not by looking at them. Nothing was tried on Windows or Linux, against a live SSH server, or with Windows PowerShell 5.1 and fish 4.
- Environments: nothing is asked inside tmux, screen or any full-screen program. Aliases, scripts and functions are not seen through. Multi-line commands are judged line by line. A password prompt in other words than password/passphrase/PIN/verification code is not recognised. Enter sent as a kitty/modifyOtherKeys sequence is not detected. A manual choice of environment is lost on restart.
- Blocks: bash older than 4.4 (macOS `/bin/bash`) has no `PS0`, so prompts are marked but there are no statuses, durations or notifications. tmux mixes the marks of its panes. With 200 blocks in a full scrollback, bulk output is about five times slower than with none (90 ms against 18 ms for 20,000 lines, measured without a window). A program can fake marks and so one "finished" notification per threshold.
- Command line bars: seen on a test page, not inside the application. Without marks, a command recalled from history on a slow connection may be missed, a two-line prompt gets the bar on its second line only, and a program's own `> ` prompt gets one too.
- Colours for plain output: seen on a test page, not inside the application. They go by what a line looks like, so a word such as `ERROR` in ordinary text is coloured too. Not inside tmux when it uses the alternate screen, which is its default.
- Output types and viewer: never seen inside the application, nor over the WebGL renderer. Commands joined with `;`, `&&` or `||` give no hint, only the content decides. Copies stop at 50,000 rows or 2 MB. JSON numbers over about 16 digits lose precision in the tree (Copy keeps them). The band covers the left 3 px of the first column, and the label can cover the end of a command line that fills its row.
- Tunnels: a connect cannot be interrupted while it waits for TCP or for the host key answer; the session is dropped when that returns. Abandoning a login dismisses password prompts opened since the connect began, which could include another tab's prompt opened in the same moment. The jump-host set-up is a copy of about 40 lines from `SSHTabComponent`.
- Triggers: the line the cursor is on is matched only once the cursor leaves it. Text rewritten in place above earlier output is highlighted but does not notify. An accepted expression can still cost about 0.2 s on one hostile line before it is switched off.
- Quick select: a URL wrapped by tmux or vim themselves is matched only to the edge of the row; paths with spaces are cut at the space; a prompt like `me@host:~/dir` is offered as an scp-style URL. Only the focused pane gets labels.
- Session log: redaction misses `mysql -psecret`, `sshpass -p`, bare tokens without a known prefix and keys printed in unusual layouts, and is not applied to asciicast files. On a crash up to about 250 ms of output is lost. Programs that paint the screen without the alternate screen leave fragments in text logs.
- The new strings are English only.
