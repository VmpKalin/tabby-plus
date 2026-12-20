# Security review of the fork's code (2026-12-20)

A read-through of everything Tabby Plus adds to Tabby, looking for ways the tool could hurt the person using it:
a hostile or compromised server, a host file that came from somewhere else, text printed in a terminal, a
link clicked in a browser. Four reviewers read the code by area; each finding below was then checked against
the code before it was changed.

Nothing here was tried against live servers or on Windows or Linux. The fixes are covered by unit tests where
the logic can be tested without the application; dialogs and wiring between services are covered by the
type check and the build only. What is still open is listed at the end.

The weak key derivation of Tabby's vault is a separate, older finding: see `FEATURE_AUDIT.md`.

## What held

- A changed or revoked host key blocks the connection on every path, including reconnects and jump hosts.
- No password, passphrase, one-time code or private key reaches logs, notifications, error texts or the
  plain-text configuration.
- `Match exec`, `LocalCommand` and `KnownHostsCommand` from SSH configs are never run. Ansible inventories
  cannot run code (YAML is loaded without custom types) and their password variables are not read.
- Text from servers and files is never rendered as HTML.
- No command line is built from host, user or session names without quoting; local helpers are started
  without a shell.

## Found and fixed

### Host files that came from somewhere else (`tabby-hosts`, `tabby-switcher`)

| Finding | Fix |
|---|---|
| `ProxyCommand` in an added SSH config ran a local program when the server was clicked; the panel did not show it | Not read from added files; a warning names the hosts. `~/.ssh/config` itself is unchanged |
| An added SSH config could switch on agent forwarding, X11 forwarding and port forwards | Not read from added files; warning |
| A crafted file could freeze the application at every start (YAML aliases, huge ranges, `Include` of the whole disk or of a device, deep group chains) | Work budgets per file; `Include` from added files limited to plain patterns, regular files, 4 MB each; one unreadable file no longer hides the others |
| `tabby-plus ssh name` could go to a host-file entry instead of the user's own profile or `~/.ssh/config` alias of that name | Own profiles and `~/.ssh/config` are matched first |
| Addresses and users from Ansible inventories were not validated; names could carry invisible characters | Same checks as for plain lists; control and format characters removed from names |
| In a "host user password" list the extra words became the server's name, shown and kept in recent profiles | Only the first word is the name |
| Network (UNC) paths in `Include` or key paths from a file | Rejected |

### SSH (`tabby-ssh`, `tabby-terminal`)

| Finding | Fix |
|---|---|
| The host key dialog had its keyboard focus on "Accept and save" and can open while you type elsewhere | Focus starts on Cancel |
| A known host presenting a key of another type got an acceptable prompt instead of a block | The key types on record for the host are asked for first, as OpenSSH does, so a real server presents the pinned key |
| The answer to the prompt was applied without looking at `known_hosts` again | Checked again; a conflicting record refuses the connection |
| An unreadable `known_hosts` counted as "no file", making every host look new | Only a missing file means "no file"; anything else blocks |
| With host key checking switched off, a changed key still received the saved password and agent forwarding | Neither is used in such a session |
| A password that the server rejected could still be saved | Forgotten on rejection |
| The working directory a terminal reports about itself could contain control characters and was later typed into a remote shell | Ignored when reported, refused when about to be typed |
| X11 channels opened by a server were bridged without X11 being requested; shared connections ignored the agent-forwarding setting | Both closed |

### Snippets, tmux, workspaces (`tabby-snippets`, `tabby-tmux`, `tabby-workspaces`, `tabby-sidebar`)

| Finding | Fix |
|---|---|
| Every connected SSH host was asked for its tmux sessions every 30 s, wanted or not | Only while a tmux panel is visible; a host without tmux is left alone until Refresh; `tmux.backgroundPolling` switches it off |
| Workspace start-up commands were typed into whatever was reading: an attached tmux session, a login menu, a half-typed line | Not typed into tmux panes or after a key press; waiting is bounded; the list shows how many commands a workspace runs |
| `{{@clipboard}}` and `{{@cwd}}` went to the terminal unseen; with "Run" a multi-line clipboard ran line by line | A preview is always shown for a clipboard that is run, and for tab-reported values with control or shell characters |
| The bracketed-paste guard could be bypassed by nesting markers | Stripped until nothing changes |
| tmux kill/rename could act on another machine behind the same name | Tied to the connection the list came from; proxy settings are part of the host's identity |
| Variables named like `password` or `token` were remembered in plain text unless marked secret | Treated as secret by name |
| Parked tabs were stored with their unsanitised profile | Stored without credentials and login scripts |
| Smaller: pane count shown for broadcast mode, Enter auto-repeat ignored in dialogs, hotkey migration avoids taken combinations, tmux results no longer misread when a login script prints text | |

### SFTP, shell integration, links (`tabby-sftp-plus`, `tabby-electron`, `extras`)

| Finding | Fix |
|---|---|
| "Edit locally" handed a remote file to the system's default handler, which runs scripts and executables | The copy is always private (0600); for runnable names or executable files it asks first, Cancel by default |
| Downloads kept the server's execute permission | Removed unless "Keep execute permission on downloads" is ticked |
| A server could fill the disk or memory (endless file, endless folder tree, endless command output) | Size, count and depth limits; scanning can be cancelled |
| A prepared `name.part` (also as a symbolic link) was written through or replaced without a question | Links refused, new part files created exclusively, a foreign part is asked about |
| Files in transfer were readable by other users until the end | Part files are private from the start; a failed permission change is reported |
| Permanent remote delete was Delete, Enter; the dialog showed bare names | Focus on Cancel; host, folder and number of folders shown |
| Local names from the server were trusted to be plain names | Own check for `..`, separators and NUL |
| Windows "Open here" command was written to the registry unquoted, with a space in the path | Quoted |
| Nemo actions passed the folder unquoted | `Quote=double` |
| The confirmation for `run` and `paste` from a command line or link had the dangerous button as default | Cancel is the default |

## Still open

- **Nothing was exercised live.** Host key preference order depends on the SSH library honouring the order it
  is given; exclusive create depends on the server honouring the flag. Both need a look against real servers.
- **A session with a changed key and checking switched off** still tries agent authentication, and a password
  typed by hand with "remember" ticked is stored on success. Switching the check off is the user's decision;
  keeping it on avoids all of this.
- **`tabby-plus://ssh?target=…` links** open a connection without a question from the application (as upstream's
  `quickConnect` does). The host key prompt still comes first.
- **A password that looks like a host name** on an `/etc/hosts`-style line stays visible as an alias.
- **Availability check** tries whatever ports the file lists, on request only.
- **`tabby-hosts` warnings for some SSH config directives** still quote the directive's value.
- **No update channel**: an installed copy does not learn about security fixes; see the README.
- **Electron settings are upstream's** (`nodeIntegration` on, no context isolation): anything that could run
  script in the window would have full access. The review found no place where outside text becomes HTML.
- New interface texts are in English only.
