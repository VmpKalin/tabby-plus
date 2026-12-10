# Feature audit

What upstream Tabby (commit `4f0654da`, v1.0.238+49) already does for each required feature, what is
missing, and where the fork adds it. The per-section tables give the state **in upstream**; "Final status in the fork" gives the result. Evidence paths are relative to the repository root.

Legend: **Present** = meets the acceptance criteria, **Partial** = exists with gaps, **Missing** = not there.

## Final status in the fork

State of `main` after all feature branches were merged. "Checked" refers to the result rows (R…) in
[`TEST_PLAN.md`](TEST_PLAN.md); everything was checked on macOS against the lab, nothing on Windows.
The per-section tables further down describe **upstream** and are kept as the audit record.

| # | Requirement | Status | How | Checked |
|---|---|---|---|---|
| 1 | Hosts in groups | Present (upstream) | — | Used throughout |
| 1 | Tags, note, favourite per host | Implemented | `tabby-switcher` (profile keys, dialog, Ctrl-D/Ctrl-E in the switcher) | Unit tests; dialog not run (R30) |
| 1 | Fuzzy search over hosts and tabs; recent and favourites first | Implemented | `tabby-switcher` | R2 |
| 1 | Tab rename, colour, pin, reorder | Present (upstream) | — | Not re-checked |
| 2 | Password, key file, key from vault; Ed25519/ECDSA/RSA; OpenSSH and PPK | Present (upstream, `russh`) | — | R7 (Ed25519, password); other key types not run |
| 2 | Readable errors | Implemented | `tabby-ssh` errors module | Unit tests; R14 |
| 2 | Auto-reconnect with backoff; "disconnected, press R" | Implemented, opt-in | `tabby-ssh`, `tabby-terminal` | R11 partly; R12 not run in the app |
| 3 | `~/.ssh/config` import: Include, wildcards, forwards, ProxyJump; linked or copied; idempotent | Implemented | `tabby-ssh` own evaluator; `Match` supports only `all` and `originalhost` | Parser unit tests; not run in the app (R30) |
| 4 | Local profiles (PowerShell, cmd, WSL, Git Bash) | Present (upstream) | — | Not run (Windows) |
| 4 | Explorer "Open terminal here" into the running instance | Present (upstream), re-keyed for the fork | registry keys `…\shell\TabbyPlus` | Not run (Windows) |
| 4 | Linux file-manager integration | **Partial** | Documented with ready-made entries in `extras/linux/` (Nautilus, Dolphin, Nemo, Thunar) | Not run on Linux |
| 4 | CLI `open <path>`, `ssh <alias>` | Implemented | `app/lib/cli.ts`, `tabby-switcher` | R27 (packaged macOS build) |
| 4 | Global (quake) hotkey; ConPTY | Present (upstream) | — | Not run (Windows) |
| 5 | Splits, zoom | Present (upstream) | — | Not re-checked |
| 5 | Named workspaces | Implemented | `tabby-workspaces` | R22 (save); open not checked |
| 5 | Snippets with variables | Implemented | `tabby-snippets` | R21; variable unit tests |
| 6 | Local, remote, dynamic forwards per host and ad hoc; panel with status, bytes, start/stop; port-in-use error | Implemented | `tabby-ssh` Ports panel | R13, R14 (local); remote and dynamic not run |
| 7 | Jump hosts, chains with per-hop auth | Present (upstream) + per-hop host key checks | — | R8 (one hop); two hops not run in the app |
| 7 | SSH agent (Windows OpenSSH agent, Pageant, `SSH_AUTH_SOCK`); agent forwarding opt-in | Present (upstream) | — | Not run |
| 7 | Keyboard-interactive 2FA with several rounds | Implemented (new form) | `tabby-ssh` | R9, R10; multi-prompt host not run in the app |
| 8 | Dual-pane SFTP from the active session, queue, progress, cancel, retry, chmod, rename, delete, mkdir | Implemented | `tabby-sftp-plus` | R23, R24; rest R25 (lab script) |
| 8 | Resume | Implemented with a limit | Upload: SFTP append. Download: needs `tail` and `head` on the server, because `russh` has no seek; otherwise it starts over and says so | R24 |
| 8 | Drag and drop; edit locally, upload on save | Implemented | `tabby-sftp-plus` | **Not run** (R26) |
| 8 | Responsive with thousands of files | Implemented (virtual list) | `tabby-sftp-plus` | 4000-file folder in the lab script and a browser harness, not in the app window |
| 9 | Read/write `~/.ssh/known_hosts`, hashed names, SHA256 prompt, changed key blocks, replace only by a separate action | Implemented | `tabby-ssh` | R4, R5, R6; unit tests |
| 10 | Global switcher over tabs, panes, hosts, workspaces, recent folders, tmux sessions; under 100 ms with 50+ tabs | Implemented | `tabby-switcher` | R2, R3, R17, R22, R27 |
| 11 | tmux: attach on connect, list/attach/create/rename/kill, switcher and panel, re-attach after reconnect | Implemented | `tabby-tmux` | R16, R17; sessions tab not run (R18); WSL path not run |
| 12 | Park tabs, restore after restart | Implemented | `tabby-workspaces` | R19, R20 |
| — | Secrets only in vault or keychain, never logged | Kept | New code stores no secrets; snippets' secret variables are never saved | R29 |
| — | Vault strength | **Weak, unchanged** | PBKDF2-SHA512 100k, 8-byte salt, AES-256-CBC without a MAC. Proposal in "Security" below; crypto was not changed | — |

## 1. Host list, groups, search, tabs

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Profiles in groups/folders | Present | `tabby-core/src/api/profileProvider.ts:39` (`ProfileGroup`, nested via `parentGroupId`), `profiles.service.ts:278,560-614` | — | Verify only |
| Tags and note per host | Missing | `Profile` interface has no such fields | No fields, no UI | `tabby-switcher`: extra profile keys `tags`, `notes`, `favorite` (kept by `writeProfile`), edited from a "Tags & note" command |
| Fuzzy search by name, hostname, user, group, tag | Partial | `selectorModal.component.ts:75-100` — `fuzzy-search` over `name`, `group`, `description` (SSH description = host only) | User, port, tags not searched; no multi-word queries | `tabby-switcher` host source with its own ranking |
| Recent and favourite hosts on top | Partial | Recent: `profiles.service.ts:214-226,309-336`. No favourites | Favourites | `tabby-switcher` |
| Tabs: rename, colour, pin, reorder | Present | `app.service.ts:478` rename, `commands.ts:227` colours, `app.service.ts:418` pin, drag (`appRoot.component.pug:33`) + `move-tab-left/right` hotkeys | — | Verify only |

## 2. SSH auth, errors, reconnect

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Password / key file + passphrase / key from vault | Present | `tabby-ssh/src/session/ssh.ts:170-271,945-988`, `vault.service.ts:266` (`vault://`) | — | Verify in lab |
| Ed25519, ECDSA, RSA; OpenSSH and PPK | Present | `russh` 0.1.38 (ssh-key + PPK parser); `getSupportedKeyTypes()` lists ed25519, ecdsa-nistp256/384/521, rsa-sha2-256/512 | No OpenSSH certificates | Verify in lab |
| Human-readable errors | Partial | `sshTab.component.ts:174-187`, `ssh.ts:499,750,983` | Raw Rust/OS error strings; every failure is attempted twice (multiplex retry) | Core patch: one error-mapping helper + tests |
| Auto-reconnect with backoff, "disconnected" state | Partial | `connectableTerminalTab.component.ts:50-77` (`behaviorOnSessionEnd: reconnect`, "Press any key to reconnect") | No backoff or limit; a failed reconnect ends the loop with no prompt | Core patch in `tabby-terminal`/`tabby-ssh`: backoff, visible state, R to reconnect |

## 3. `~/.ssh/config` import

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Import with Include, wildcards, HostName/User/Port/IdentityFile/ProxyJump/forwards | Partial | `tabby-electron/src/sshImporters.ts:37-52,114-158,322-436` (`ssh-config` v5) | Lowercase `host` ignored; ProxyJump chains and `user@host:port` produce a dangling id; IPv6 forwards; `HOME` unset on Windows | Fix in place (small core patch), extract pure functions |
| Idempotent re-import, manual hosts untouched | Present | Stable ids `openssh-config:<sha256(alias)>`, `isBuiltin` | — | Keep |
| Linked or copied | Partial | Always linked (re-read, read-only) | No "copy" mode | Add `ssh.configImportMode` + "copy to my profiles" action |
| Parser unit tests | Missing | none | — | Add |

## 4. Local terminals, "open here", CLI, global hotkey

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| PowerShell, cmd, WSL distros, Git Bash profiles | Present | `tabby-electron/src/shells/{windowsStock,powershellCore,wsl,gitBash}.ts` | — | Verify on Windows |
| Explorer "open here" into the running instance | Present | `shellIntegration.service.ts` (HKCU keys, `open "%V"`), single-instance → `TerminalCLIHandler` | Toggle in Settings, not done by installer | Keep; document |
| Linux file managers | Missing | — | — | Plugin-free: document + ship Nautilus script / KDE service menu under `extras/` |
| CLI `open <path>` | Present | `app/lib/cli.ts`, `tabby-local/src/cli.ts:8` | — | Verify |
| CLI `ssh <host-alias>` | Missing | only `profile <exact name>` and `quickConnect ssh …` | — | `CLIHandler` in `tabby-switcher` + entry in `app/lib/cli.ts` |
| Global show/hide hotkey (quake) | Present | `toggle-window` (`tabby-electron/src/hotkeys.ts:13`), docking settings (`docking.service.ts`) | — | Verify |
| ConPTY behaviour | Present (unverified) | `tabby-local/src/session.ts:110-133` (`useConptyDll`, fallback) | Needs a Windows machine | Checklist in TEST_PLAN |

## 5. Splits, workspaces, snippets

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Split, keyboard focus, resize, zoom | Present | `splitTab.component.ts:658,630,523,377` | Keyboard resize hotkeys unbound by default | Verify |
| Named workspace (tabs + splits + commands) | Partial | "Save layout as profile" saves **one** split tab (`tabby-core/src/profiles.ts:16-58`) | No multi-tab workspace | `tabby-workspaces` |
| Snippets with variables | Missing | — | — | `tabby-snippets` |

## 6. Port forwarding

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Local / remote / dynamic, per host and ad hoc | Present | `tabby-ssh/src/session/forwards.ts`, `ssh.ts:819-878`, `sshPortForwardingModal.component.ts` | Ad hoc forwards lost on reconnect | Keep |
| Panel with status, bytes, start/stop | Partial | Modal lists forwards with delete only | No status, counters, stop/start | Core patch: counters in `socketChannel.ts`, state in `forwards.ts`, modal UI |
| Clear "port in use" error | Partial | Raw `listen EADDRINUSE` in a toast | — | Map to a clear message |

## 7. Jump hosts, agent, 2FA

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| ProxyJump, chains, per-hop auth | Present | `sshTab.component.ts:65-147` (recursive, each hop its own profile) | UI picker excludes imported profiles; importer breaks on chains (see 3) | Fix importer + picker |
| Agent: OpenSSH pipe, Pageant, `SSH_AUTH_SOCK`; forwarding opt-in | Present | `ssh.ts:305-371`, `agentForward` per profile | — | Verify |
| Keyboard-interactive, multi-prompt | Present | `ssh.ts:754-801`, `keyboardInteractiveAuthPanel.component.*` | Prompts shown one at a time; no cancel button | Small polish: show all prompts of a round together, add Cancel |

## 8. SFTP

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Browser from the open session | Partial | `sftpPanel.component.*` single pane, `sshSession.openSFTP()` | Not dual-pane | `tabby-sftp-plus` |
| Upload/download files + folders, drag and drop, queue with progress/speed/cancel/retry | Partial | `FileTransfer` (`tabby-core/src/api/platform.ts:23`), `transfersMenu.component.*` | No queue, no retry, drop-in only | `tabby-sftp-plus` |
| Resume | Missing | `russh` SFTP file has no seek (`native.d.ts`) | Needs native support or a workaround | `tabby-sftp-plus`: investigate append/exec-based resume; else document |
| chmod, rename, delete, mkdir, edit locally | Partial | delete/mkdir/edit-locally exist; `sftp.chmod/rename` exist in API but no UI; delete has an un-awaited `unlink` race (`sftpDeleteModal.component.ts:45`) | — | `tabby-sftp-plus` + one-line race fix |
| Thousands of files | Partial | plain `*ngFor` | No virtualisation | `tabby-sftp-plus` (CDK virtual scroll) |

## 9. known_hosts

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Read/write `~/.ssh/known_hosts` | Missing | Keys live only in `config.yaml` `ssh.knownHosts` (`sshKnownHosts.service.ts`) | — | Core patch in `tabby-ssh`: file is the source of truth, config store kept as read-only legacy |
| Unknown host prompt with SHA256 + type | Present | `hostKeyPromptModal.component.*` | — | Keep |
| Changed key blocks | **Missing (security)** | Same dialog offers "Accept and remember" for a changed key | Must block | Block; replacement only via a separate explicit action |
| Hashed hostnames | Missing | — | — | HMAC-SHA1 matching (Node `crypto`) |
| Unit tests | Missing | — | — | Add |

## 10–12. Switcher, tmux, parking

| Feature | Upstream | Evidence | Gaps | Plan |
|---|---|---|---|---|
| Global switcher | Missing | Profile selector only (`showProfileSelector`) | — | `tabby-switcher` (extension point `SwitcherSourceProvider`) |
| tmux attach on connect, list/manage sessions | Missing | Login scripts could type a command; `openExecChannel` exists (`ssh.ts:927`) | No remote-command option | `tabby-tmux` + small `remoteCommand` core patch |
| Parking tabs | Missing | `AppService.removeTab` keeps the tab alive (`app.service.ts:178`) | — | `tabby-workspaces` |
| Restore tabs after restart | Present | `tabRecovery.service.ts`; local cwd (`terminalTab.component.ts:78`), SSH reconnects (`recoveryProvider.ts`) | Parked tabs not covered | `tabby-workspaces` persists parked tabs |

## Security

| Topic | Finding | Action |
|---|---|---|
| Secret logging | No password/passphrase/OTP logging found; prompts' *instructions* are logged (`ssh.ts:636`) | Keep; re-check new code |
| Secret storage | Vault or OS keychain via `keytar` (`passwordStorage.service.ts`). `options.password` in a profile is honoured if someone hand-writes it into config | Document; new plugins never write secrets to config |
| Vault crypto | PBKDF2-HMAC-SHA512, 100 000 iterations, 8-byte salt, AES-256-CBC **without a MAC** (`vault.service.ts:13-98`) | **Weak**: unauthenticated and under-iterated. Proposal (not implemented, per the brief): v2 format with AES-256-GCM, 16-byte salt, PBKDF2 ≥ 600 000 or scrypt via Node `crypto`, transparent migration on unlock |
| WinSCP hand-off | Password/passphrase passed on the command line (`ssh.service.ts:44-65`) | Document as known issue |
| Dependencies | `yarn audit` in `app/`: 1 critical, 125 high (mostly transitive build/runtime deps of upstream) | Triage in the final report |
