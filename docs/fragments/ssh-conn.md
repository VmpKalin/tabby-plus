# ssh-conn: readable errors, reconnect with backoff, Ports panel, keyboard-interactive dialog

## Decisions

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

## Upstream patches

| File | Change | Why no extension point |
|---|---|---|
| `tabby-terminal/src/api/connectableTerminalTab.component.ts` | Disconnected state machine: status line with countdown, R/Enter/Ctrl+C/Esc handling (`sendInput` override), backoff timers cleared on destroy, hooks `getReconnectPolicy()`, `wasSessionLostUnexpectedly()`, `getReconnectTargetName()`, `lastConnectFailure` | Reconnect behaviour is hard-coded in this base class |
| `tabby-terminal/src/api/reconnectBackoff.ts` (new) | Pure backoff schedule + key classification | — |
| `tabby-terminal/src/index.ts` | One export line (`ReconnectPolicy`, `normalizeReconnectPolicy`, `DEFAULT_RECONNECT_POLICY`) | — |
| `tabby-ssh/src/session/ssh.ts` | `start()`: pausable connect deadline, typed errors, host-key-rejected flag; `_handleAuth()`: tried/accepted method tracking, stored-password deletion only on rejection, keyboard-interactive saved-password/cancel/remember logic; forwards: `startPortForward`/`stopPortForward`/`restoreForwards`/`takeRestorableForwards`, `forwardsChanged$`, remote bound port, readable forward/key/agent messages; `connectionLost`. `verifyHostKey` and `openShellChannel` untouched | Session internals |
| `tabby-ssh/src/session/forwards.ts` | Runtime state (`stats`, `boundPort`, `adHoc`, `stopped$`), socket tracking so stop closes connections, listener errors after startup | — |
| `tabby-ssh/src/session/socketChannel.ts` | Optional `stats` argument: byte and connection counting | — |
| `tabby-ssh/src/session/{errors,connectTimeout,forwardState,keyboardInteractive}.ts` (new) | Pure modules | — |
| `tabby-ssh/src/components/sshTab.component.{ts,pug}` | Error output through the mapping, restricted multiplex retry, hop naming, cleanup of sessions that failed to start (they kept their jump host referenced), reconnect hooks, forward restore | — |
| `tabby-ssh/src/components/sshPortForwardingModal.component.{ts,pug,scss}` | Panel with status, counters, start/stop/remove | — |
| `tabby-ssh/src/components/sshPortForwardingConfig.component.{ts,pug}` | `showList` input (default true; profile settings unchanged) | — |
| `tabby-ssh/src/components/keyboardInteractiveAuthPanel.component.{ts,pug,scss}` | One form per round, Cancel | — |
| `tabby-ssh/src/reconnectConfig.ts`, `components/sshReconnectSettings.component.{ts,pug}` (new) | `ssh.reconnect.*` defaults and settings tab | Kept out of `config.ts` / `sshSettingsTab` (other owner) |
| `tabby-ssh/src/index.ts` | Two provider lines, one declaration, two imports | — |

Removed upstream behaviour: the toast "Could not set up port forward on {host}" for a failed jump tunnel (the terminal now shows the readable error once); the "Forwarded …/Stopped forwarding …" toasts of the Ports modal (the row shows the state).

## Changelog

- SSH errors are readable: a short message, a hint what to check, and the original text after it. Covers authentication (with the methods tried and the ones the server accepts), unknown host, refused, timed out, unreachable, reset, non-SSH port, algorithm mismatch (with both lists), private key problems (missing file, wrong passphrase, public key selected, damaged/unsupported format), SSH agent not running, proxy failures, jump hosts (names the hop that failed), port forwards.
- Connecting gives up after 20 s by default ("timed out after 20 s") instead of the operating system's timeout; the profile's "Ready timeout" still overrides it. The timeout no longer runs while the host key prompt is open.
- A failed connection is no longer attempted twice: no duplicate password prompts, host key prompts or error lines.
- A saved password is no longer deleted when the connection fails for another reason (network error, cancelled prompt, wrong one-time code).
- Disconnected tabs say so: "Disconnected from host at 14:32 — press R to reconnect". A failed first connection ends in "press R to retry".
- Automatic reconnect with exponential backoff for dropped connections (profile: "When session ends: Reconnect", or globally in Settings → SSH reconnect). Shows the countdown and attempt number; R reconnects now, Ctrl+C or Esc cancels. Sessions you end yourself (exit, logout, tmux detach, Disconnect) are not reconnected.
- Port forwards added in the Ports panel come back after a reconnect.
- Ports panel: status per forward (starting / listening / error / stopped), open connections, bytes sent and received, start/stop without removing, errors shown on the row ("Local port 8080 is already in use by another program"). Stopping a forward closes its open connections. Remote forwards on port 0 show the port the server chose.
- Keyboard-interactive (2FA) dialog shows all prompts of a round in one form, Enter moves between fields, Cancel aborts cleanly; "Save password" is only offered for password prompts and never for one-time codes; a saved password answers a password-only round by itself.

## Test plan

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

## Known gaps

- Not run in the GUI (not allowed for this branch): the Angular templates (2FA form, Ports panel, settings tab) were never rendered. The plugin build is JIT, so it does not type-check templates either: every binding was checked by hand against its component (inputs/outputs, pipes, `ngModel` + `name` inside the form), which catches wrong names but not layout or focus behaviour; the tab state machine was exercised headlessly on a stand-in base class, the session code against the lab. Rows 1–28 above are for the integrated GUI pass. Nothing was run on Windows; Windows error texts in the mapping come from the Winsock error table, not from a capture.
- PuTTY `.ppk` samples were not captured empirically (no PuTTYgen on the build machine); `Ppk(Encrypted)` / `Ppk(IncorrectMac)` are taken from the existing code, `Ppk(IncorrectMac)` was reproduced with a malformed file.
- A connect that timed out cannot be aborted in the native module: the socket stays until the OS or the server gives up (if it still completes, the connection is closed immediately).
- Several tabs that reconnect at the same moment each open their own connection instead of sharing the first one (upstream has the same race on start-up); jitter spreads them, and prompts may appear once per tab.
- Friendly messages and the status line hints from the pure modules are English only; the status line itself goes through `translate` but the new strings have no translations yet.
- Per-profile overrides of the backoff numbers are not exposed; `ssh.reconnect.*` is global.
- The remote-forward "address already in use on the server" case cannot be told apart from "not permitted": the server only answers `RequestDenied`, so the hint lists the possible causes.
