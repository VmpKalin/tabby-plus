# Changelog

What Tabby Plus adds or changes compared to upstream Tabby (base: Eugeny/tabby `4f0654da`, v1.0.238+49).

## Unreleased

### Security

- Security review of the fork's code; findings and fixes are in `docs/SECURITY_REVIEW.md`. The ones you may notice:
  - A host file you add can no longer bring a `ProxyCommand`, agent/X11 forwarding or port forwards with it; the panel says what it left out.
  - The host key dialog starts with the focus on Cancel; a known host is asked for the key type on record first.
  - "Edit locally" asks before opening a script or executable; downloads lose their execute permission unless you tick "Keep execute permission on downloads".
  - Remote delete shows host and folder and starts on Cancel.
  - tmux sessions are only looked up while a tmux panel is open (`tmux.backgroundPolling` switches it off).
  - Workspace start-up commands are not typed into tmux panes or after you pressed a key.
  - A snippet that runs the clipboard, or uses a directory or host reported by the terminal that contains shell characters, shows a preview first. Variables named like `password`, `token` or `key` are masked and not remembered.
  - In plain host lists only the first word after the address is the server's name.
- Updated Electron to 43.9.2, `shell-quote` to 1.12.0, `js-yaml` to 4.3.3 and the build-tool dependencies flagged by `yarn audit` (`cross-spawn`, `undici`, `ws`, `brace-expansion`, `minimatch` and others) to patched releases. Remaining advisories are listed with reasons in `docs/TEST_PLAN.md`.

### Disconnected tabs

- A tab whose connection failed can be left from the keyboard: Q or Ctrl+D closes it, E edits the connection and connects again, L opens a local terminal in its place. Typing anything else says why commands do not run there.
- Fixed: a connection through a proxy command (`ssh -W …`) could hang until the timeout although the command had already ended, and left the command running after a timeout. The end is now noticed at once, the command's own messages are shown in the tab, and its process is stopped with the connection.
- Fixed: an `ssh` proxy command whose key could not be used sent empty passwords to the server, which counts as failed logins and could get your address banned by fail2ban. It no longer tries passwords.

### Languages

- Russian is no longer among the interface languages. If it was selected, the application follows the system's languages.

### About page

- The application calls itself Tabby Plus everywhere, in every language: window title, tray, dialogs, welcome and start pages. The Help menu links to this repository, its issues and the original Tabby.
- On Windows, switching on shell integration no longer removes the "Open Tabby here" entries of an installed Tabby.
- Settings → Application names Tabby Plus and links to this repository, its issue form and this changelog instead of Tabby's; "Based on Tabby" links to the original. The update button and the analytics and automatic-update switches, which did nothing in this build, are gone.

### Environments and a question before a dangerous command (`tabby-environments`)

- Settings → Environments: Production (red), Staging (amber) and Development (green) to start with. A tab gets its environment from rules on the profile, its group, its name or its host (`*prod*`), or by hand with "Set environment for this tab…". No rule ships switched on; one button adds the usual three.
- A tab in an environment has the environment's colour and a badge (`PROD`) in the corner of each pane.
- Production asks before a dangerous command: Enter is held and a dialog shows host and command, with Cancel as the default. "Dangerous" is a list of patterns you can edit (`rm -rf`, `DROP`, `kubectl delete`, `terraform destroy`, `shutdown` and others); an environment can also ask before every command. A paste of several lines always asks.
- The typed line is followed on a best-effort basis; when it cannot be known (history, cursor keys, completion) the line on screen is used. Nothing is asked inside full-screen programs, which includes tmux.

### Command blocks and "it finished" notifications (`tabby-blocks`)

- With shell integration (OSC 133 marks, the same ones VS Code, WezTerm, kitty and iTerm2 use) each command becomes a block: jump to the previous or next prompt, copy the output or the command line of a block, see a mark coloured by exit status and the duration of long commands.
- Settings → Command blocks has the snippet for bash, zsh, fish and PowerShell to paste into the shell's start-up file (on the server for SSH). Tabby Plus does not edit start-up files itself. Without the snippet the plugin does nothing.
- A command that ran longer than 15 s and ends while you are in another tab or window raises a desktop notification with its status and duration.
- "Notify when this tab goes quiet" for shells without integration.

### Command lines stand out (`tabby-blocks`)

- Every command line gets a tinted bar with a line above it, so it is clear what was typed and where its output starts. The bar is red when the command failed.
- Command blocks work in local zsh terminals without any setup, and `~/.zshrc` is not changed. New tabs only.
- On servers and in other shells, the line where you press Enter gets the bar if it looks like a prompt with a command.
- All three can be switched off in Settings → Command blocks.

### Split panes are easy to tell apart (`tabby-core`)

- A visible line between panes, and a frame in the accent colour around the active one. A tab with one pane looks as before.

### Plain output in colour (`tabby-blocks`)

- Levels, times, JSON, addresses, HTTP statuses, numbers and Ansible headings are coloured in output that the program left plain, and lines that report an error or a warning get a faint tint. Works in every terminal, SSH included.
- Only the screen changes: copied text and recordings are as the program printed them.
- On by default. Switch it with "Colour plain output" in the context menu under Command blocks, with a hotkey, or in the settings.

### Output types and "Open rendered" (`tabby-blocks`)

- With shell integration, the output of a command gets a coloured band along its whole height and a label on the prompt line when its type is recognised: `MD`, `JSON`, `DIFF`, `TABLE`, `HTTP`, `LOG` or `ERR`. The text itself is not changed; output that is not clearly one of these gets no label.
- A click on the label (or "Open rendered" in the context menu and the command palette) opens a copy of the output in a pane on the right: rendered Markdown, a collapsible JSON tree, a side-by-side diff, a table that can be sorted and filtered, HTTP headers apart from the body, a log with a level filter. The type can be changed by hand.
- Rendered Markdown runs no scripts and loads nothing from the network; links open in the browser, http and https only.
- Settings → Command blocks → "Output types" switches bands, labels, detection by content and each type.
- Fixed: a split with a pane that cannot be restored came back after a restart with an empty area in its place.

### Tunnels (`tabby-tunnels`)

- Saved SSH port forwards with a switch, without a terminal tab: local, remote and dynamic (SOCKS), on any SSH profile including its jump hosts. The list (toolbar button "Tunnels…") shows state, the reason of an error and the local address with a Copy button.
- A tunnel uses the same host key check and login as a tab. A changed host key refuses the tunnel even when host key verification is switched off.
- Listening on anything but the loopback address needs a tick per tunnel. A local port that is taken is an error, never another port.
- Optional per tunnel: start with the application, reconnect after a drop (never after a failed login or a host key problem).
- "Save as tunnel" for forwards already defined on a profile.

### Triggers (`tabby-triggers`)

- A regular expression on finished output lines leads to a highlight, a desktop notification, the tab's activity mark or the bell. Scope per trigger: all tabs, profiles, a group, or a pattern on name or host.
- Three examples ship switched off (`error|fatal|panic|exception`, `warn(ing)?`, `FAILED`). Settings → Triggers has a test box and import/export.
- There is deliberately no action that types into the terminal or runs a program. Expressions that could hang the window are refused; a slow one is switched off for the session.

### Quick select (`tabby-quickselect`)

- `Ctrl-Shift-G` / `⌘-Shift-G` labels every URL, IP address, path, `file:line`, git hash, UUID, e-mail address, AWS ARN and resource id on screen with one or two letters; typing the label copies the text. Shift on the last key also pastes it at the prompt (one line, control characters removed).
- "Quick open" (no default key) labels only http and https links and opens the chosen one in the browser.
- Custom patterns in Settings → Quick select.

### Session log (`tabby-session-log`)

- Records the output of a tab to a file, off by default: plain text (escape sequences removed, best-effort redaction of passwords, tokens and private keys) or asciicast v2 for replay with asciinema (raw, no redaction). A recording pane shows a red REC badge.
- Only output is recorded, never the keyboard. Whatever a program prints is in the file, including the echo of what you type. On tabs that echo locally (serial, telnet, local-echo input modes) it asks first.
- Files are created private (0600) in `session-logs` next to the configuration file, never overwrite another file, rotate at 50 MB. Old logs are deleted only if you set a limit, and only files this plugin wrote.
- Auto-record rules must be confirmed on each computer, so a synced configuration cannot switch recording on.

### Servers from host files (`tabby-hosts`)

- New panel "Servers" (`⌘-Shift-L` / `Ctrl-Shift-L`, button in the tab column, start page, Shell menu): lists the servers of `~/.ssh/config` and of any host files you add (SSH configs, `/etc/hosts`, Ansible inventories in INI or YAML, plain address lists) with user, address, group and jump host. Click or Enter opens an SSH tab. Files can be picked or dropped on the panel and are re-read when they change.
- Per file: default user, port, private key and jump host for servers whose entry does not set them.
- "Check availability" tries the SSH port of the listed servers and shows the response time. It only runs on request.
- The servers are also found by the switcher and can be chosen as jump hosts.
- A tab opened from the panel is titled with the server's name, without the "(.ssh/config)" suffix.

### SSH: keys that are not in the agent

- Fixed: a profile with a private key that has a `.pub` file next to it failed with "Inconsistent" when an SSH agent was running that did not hold this key. The agent is now asked first which keys it has.

### SSH: faster detection of a dead link

- New SSH profiles report a lost connection after 3 unanswered keep-alives (about 15 s) instead of 10 (about 50 s). Profiles with their own "Max Keep Alive Count" keep it.

### Application menu and hotkey hints

- macOS menu bar: new menus Shell, Edit, View, Tabs and Tools list the application's actions (new tab, profiles, switcher, import, split, pane focus, park, snippets, workspaces, SFTP, tmux, …) with the key bindings currently set in Settings → Hotkeys. The menu follows changes of the bindings.
- Tooltips of the buttons in the tab column show the button's hotkey, e.g. "Snippets… (⌘⇧S)".
- New default hotkeys: import a terminal `⌘-Shift-O`, SFTP browser `⌘-Shift-Y`, tmux sessions `⌘-Shift-M` (`Ctrl-Shift-…` on Windows and Linux). Configs that had saved these as unbound get them once.

### Terminal list in a side column (`tabby-sidebar`)

- Open terminals are listed in a column on the left by default (`appearance.tabsLocation: left`; top, bottom and right are still available in Settings → Appearance).
- The column collapses to a narrow strip with the tab numbers and expands again: `Ctrl-Shift-B` (`⌘-Shift-B` on macOS), the first button in the column, or "Collapse or expand the terminal list" in the command palette. The state is remembered (`sidebar.collapsed`).
- Drag the inner edge of the column to change its width; a double click on the edge goes back to the standard width. The width is remembered (`sidebar.width`).
- With the tabs in a horizontal bar the same hotkey moves them into the expanded left column.

### Import a terminal from another application (`tabby-import`)

- "Import a terminal from another application…" (button in the tab column, start page, command palette, hotkey `import-terminal`, unassigned by default) lists the shells running in other terminal applications with their folder, application and foreground program, and opens a tab with the same shell in the same folder.
- macOS, sessions of Terminal.app: the output on its screen (scrolling buffer, last `import.scrollbackLines` lines, default 5000) is printed dimmed at the top of the imported tab, above the new prompt. Display only; `import.scrollback: false` turns it off. macOS asks once whether Tabby Plus may control Terminal.
- The program running in the other terminal is not moved; a notice says so when there is one.

### Fork identity

- macOS: the Finder services "Open Tabby Plus here" and "Paste path into Tabby Plus" (Settings → Application → shell integration) now start this application from wherever it is installed; upstream's workflows were fixed to `/Applications/Tabby.app`.
- `TABBY_PLUS_USER_DATA_DIR` starts a fully separate instance (own lock, window state and remembered tabs) for test runs.
- Product name "Tabby Plus", app ID `org.tabbyplus`, own user-data directory (`tabby-plus`), URL scheme `tabby-plus://`, Explorer context-menu keys and Linux package name, so it installs side by side with Tabby.
- Upstream crash reporting (Sentry), usage analytics (Mixpanel) and auto-update are disabled.
- `test-env/`: Docker SSH lab (jump chain, password, key-only, TOTP and multi-prompt hosts, tmux).

### Switcher, host metadata, CLI (`tabby-switcher`)

- Global switcher (`Ctrl-Shift-Space`, configurable under Hotkeys): fuzzy search over open tabs and
  split panes, saved profiles of every type, and recent local folders. Multi-word queries, type
  filters (`t:` `h:` `f:` `x:` `w:` `p:`), Ctrl-Enter to open a new instance.
- Rows show type, title, host, working directory, running command and "3m ago" last activity.
- Tags, a note and a favourite flag for every profile, including built-in and `~/.ssh/config` ones;
  edit from the switcher (Ctrl-E, Ctrl-D) or the tab context menu. All of it is searchable, together
  with user, port and group path.
- Favourites and recently used hosts are listed first.
- Recent local folders: Enter opens a new terminal there.
- CLI: `tabby-plus ssh <profile name | ssh-config alias | [user@]host[:port]>`, also as
  `tabby-plus://ssh?target=…`.
- Linux: "Open Tabby Plus here" for Nautilus, Dolphin and Nemo, and instructions for Thunar, in
  `extras/linux/`.
- Extension point `SwitcherSourceProvider` for other plugins.

### Parked tabs and workspaces (`tabby-workspaces`)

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

### Snippets (`tabby-snippets`)

- Snippets: named commands with variables, opened with `Ctrl-Shift-X` (`⌘-Shift-S` on macOS), the `{…}` toolbar
  button, the terminal context menu or the command palette.
- Insert a snippet at the prompt (Enter) or run it (Ctrl/Cmd/Shift+Enter); the default action is configurable.
- Variables: `{{name}}`, `{{name:default}}`, `{{env|dev|prod}}`, secret `{{!token}}`, and built-ins
  `{{@host}}`, `{{@user}}`, `{{@cwd}}`, `{{@clipboard}}`; one prompt dialog with a live preview.
- Go templates such as `docker ps --format '{{.Names}}'` work without escaping.
- Snippets can be limited to hosts (patterns) and profiles, grouped, tagged and searched.
- Multi-line snippets are sent as one bracketed paste; option to send to all panes of a split tab.
- Settings → Snippets: add, edit, duplicate, delete, reorder, groups, JSON import and export.

### tmux (`tabby-tmux`)

- SSH profiles: new option **Attach to a tmux session** (Advanced tab). Connecting attaches to the named tmux
  session and creates it if needed; reconnecting brings you back to the same session. Hosts without tmux get a
  normal shell and a one-line notice.
- New **tmux sessions** panel (toolbar button, command palette, optional hotkey): lists tmux sessions of every
  connected SSH host, of running WSL distributions and of the local machine, with attach, new, rename and kill.
- tmux sessions appear in the global switcher; choosing one focuses the tab attached to it or attaches in a
  new tab.

### SFTP browser (`tabby-sftp-plus`)

- Added: SFTP Plus, a dual-pane file browser (local left, remote right) opened from an active SSH tab without a second login. Toolbar button, tab context menu entry and hotkey `sftp-plus` (unbound by default).
- Added: panes with breadcrumbs and editable path, up / home / refresh, filter, sortable columns, multi-select, keyboard control (arrows, PageUp/PageDown, Home/End, Enter, Backspace, F2, Del, F5, F7, Tab, Ctrl+A), symlink markers, hidden-files toggle, Windows drive list.
- Added: upload and download of files and folders by button, F5, Enter on a remote file, drag between panes, and drop from the OS file manager onto the remote pane.
- Added: transfer queue panel with parallel limit, per-item and total progress, speed, ETA, pause, cancel, retry, clear finished, and a conflict dialog (overwrite / skip / rename / resume, apply to all).
- Added: resumable transfers through `.part` files (upload by append; download through `tail`/`head` on the server when available), size check and optional sha256 check.
- Added: rename, new folder, delete with confirmation, permissions dialog (checkboxes and octal, optional recursive), "edit locally" with upload on save. Local deletes go to the OS trash.
- Added: readable error messages for common SFTP and file system failures.
- Fixed: the built-in SFTP delete dialog could fail on folders because a file removal was not awaited.

### known_hosts and ssh-config import

- Host keys are now verified against and saved to the standard OpenSSH `known_hosts` file, shared with `ssh`, `scp` and `git`. Keys previously accepted in Tabby are still trusted.
- A changed host key now **blocks** the connection and shows the expected and received fingerprints with the file and line of the old key. The key can only be replaced by removing the old one under Settings → SSH → Known hosts.
- Hashed `known_hosts` entries, wildcards, negation, `[host]:port` entries and `@revoked` keys are supported; new entries can be written hashed (Settings → SSH).
- A host that is known with other key types only now gets a clearly marked warning prompt.
- Settings → SSH lists all known host keys (with filter) and lets you forget single entries.
- `~/.ssh/config` import: fixed lowercase `host`, `ProxyJump` chains and `user@host:port` hops, IPv6/bind-address forwards, `Include` inside `Host` blocks, several `Host` aliases per line, `?` wildcards, quoted and Windows paths, `HOME` not set on Windows; `Match exec` commands are no longer executed while listing profiles.
- New option to switch the `~/.ssh/config` import off, and "Copy to my profiles" to turn imported hosts into editable profiles (re-copying updates them without overwriting your edits).
- Imported hosts can be selected as jump hosts in the profile editor.

### SSH errors, reconnect, port forwards, 2FA form

- SSH errors are readable: a short message, a hint what to check, and the original text after it. Covers authentication (with the methods tried and the ones the server accepts), unknown host, refused, timed out, unreachable, reset, non-SSH port, algorithm mismatch (with both lists), private key problems (missing file, wrong passphrase, public key selected, damaged/unsupported format), SSH agent not running, proxy failures, jump hosts (names the hop that failed), port forwards.
- Connecting gives up after 20 s by default ("timed out after 20 s") instead of the operating system's timeout; the profile's "Ready timeout" still overrides it. The timeout no longer runs while the host key prompt is open.
- A failed connection is no longer attempted twice: no duplicate password prompts, host key prompts or error lines.
- A saved password is no longer deleted when the connection fails for another reason (network error, cancelled prompt, wrong one-time code).
- Disconnected tabs say so: "Disconnected from host at 14:32 — press R to reconnect". A failed first connection ends in "press R to retry".
- Automatic reconnect with exponential backoff for dropped connections (profile: "When session ends: Reconnect", or globally in Settings → SSH reconnect). Shows the countdown and attempt number; R reconnects now, Ctrl+C or Esc cancels. Sessions you end yourself (exit, logout, tmux detach, Disconnect) are not reconnected.
- Port forwards added in the Ports panel come back after a reconnect.
- Ports panel: status per forward (starting / listening / error / stopped), open connections, bytes sent and received, start/stop without removing, errors shown on the row ("Local port 8080 is already in use by another program"). Stopping a forward closes its open connections. Remote forwards on port 0 show the port the server chose.
- Keyboard-interactive (2FA) dialog shows all prompts of a round in one form, Enter moves between fields, Cancel aborts cleanly; "Save password" is only offered for password prompts and never for one-time codes; a saved password answers a password-only round by itself.
