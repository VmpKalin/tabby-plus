# ssh-trust: known_hosts verification and the ~/.ssh/config importer

## Decisions

### known_hosts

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

### ~/.ssh/config import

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

## Upstream patches

| File | Change | Why no extension point |
|---|---|---|
| `tabby-ssh/src/session/ssh.ts` | `verifyHostKey()` body replaced by a call to `SSHKnownHostsService.verify()`; unused import of the modal removed | Host key verification is a private method of `SSHSession` |
| `tabby-ssh/src/services/sshKnownHosts.service.ts` | Rewritten: file-backed store, verification, prompt orchestration, list/forget, decision cache. `getFor()`/`store()` and the `KnownHost*` interfaces are gone (no other users in the repo) | The service was the config-backed store itself |
| `tabby-ssh/src/components/hostKeyPromptModal.component.{ts,pug}` | Rewritten as a presentational dialog with four states; no accept path for changed/revoked keys | It offered "Accept and remember" for a changed key |
| `tabby-ssh/src/config.ts` | New defaults `ssh.knownHostsFile`, `ssh.hashKnownHosts`, `ssh.configImport` | Config defaults of the plugin |
| `tabby-ssh/src/components/sshSettingsTab.component.{ts,pug}` | New sections "Known hosts" and "Hosts from ~/.ssh/config" appended | Settings page of the plugin |
| `tabby-ssh/src/components/sshProfileSettings.component.ts` | One line: jump-host list includes built-in profiles | Hard-coded filter |
| `tabby-electron/src/sshImporters.ts` | `OpenSSHImporter` is a thin wrapper around the new pure module; old conversion code removed; honours `ssh.configImport`; signature-keyed cache; `os.homedir()` | The importer is the code being fixed |
| New: `tabby-ssh/src/knownHosts/{knownHostsFormat,knownHostsStore,decisionCache}.ts`, `tabby-ssh/src/importCopy.ts`, `tabby-electron/src/sshConfigImport.ts` | Pure modules | — |

No new npm dependencies.

## Changelog

- Host keys are now verified against and saved to the standard OpenSSH `known_hosts` file, shared with `ssh`, `scp` and `git`. Keys previously accepted in Tabby are still trusted.
- A changed host key now **blocks** the connection and shows the expected and received fingerprints with the file and line of the old key. The key can only be replaced by removing the old one under Settings → SSH → Known hosts.
- Hashed `known_hosts` entries, wildcards, negation, `[host]:port` entries and `@revoked` keys are supported; new entries can be written hashed (Settings → SSH).
- A host that is known with other key types only now gets a clearly marked warning prompt.
- Settings → SSH lists all known host keys (with filter) and lets you forget single entries.
- `~/.ssh/config` import: fixed lowercase `host`, `ProxyJump` chains and `user@host:port` hops, IPv6/bind-address forwards, `Include` inside `Host` blocks, several `Host` aliases per line, `?` wildcards, quoted and Windows paths, `HOME` not set on Windows; `Match exec` commands are no longer executed while listing profiles.
- New option to switch the `~/.ssh/config` import off, and "Copy to my profiles" to turn imported hosts into editable profiles (re-copying updates them without overwriting your edits).
- Imported hosts can be selected as jump hosts in the profile editor.

## Test plan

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

## Known gaps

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
