# tabby-session-log

Records what a terminal tab prints to a file, for audits and for going back over an incident.
Part of Tabby Plus. Works for local shells, SSH, serial and telnet tabs; every split pane is
recorded separately.

**Off by default.** Nothing is written until you start a recording for a tab or add an
auto-record rule.

## What ends up in the file

Only **output**: the bytes the session sends to the terminal. The plugin never reads the input
stream, so a password typed at a prompt that does not echo (sudo, ssh, `read -s`) stays out.

That is not the same as "what you type is never recorded". Whatever is echoed is output: the
commands you type at a shell, and a password typed where it is shown.

**Local echo.** Serial, telnet and raw socket profiles can echo locally (input mode "local echo"
or one of the readline modes; telnet also switches it on whenever the server asks). Tabby then
copies every typed byte into the output, passwords at hidden prompts included, and a recording
would contain them. Starting a recording on such a tab asks for confirmation first (focus on
Cancel), and such a tab is never recorded automatically; a notice says so. Every telnet tab is
treated this way.

Everything a program *prints* is recorded, and that includes secrets:

- `cat .env`, `kubectl get secret -o yaml`, `aws configure list`, a private key shown with `cat`
- a password typed at a prompt that echoes it, or given on a command line (the shell echoes the
  command you type)
- tokens in URLs and in the output of `curl -v`

Treat a session log as sensitive. Files are created readable by the owner only (`0600`, folder
`0700`; on Windows the folder's own permissions apply) and are never sent anywhere.

## Use

Right-click a terminal or its tab:

- **Record output to a text file** / **Record output as asciicast**
- **Stop recording output**, **Open the current session log** (while recording)

A recorded pane shows a red **REC** mark in its corner, and its tab gets a red dot. The same
actions are in the command palette together with "Open the session log folder". "Save scrollback
to a file" runs Tabby's own "Export to file" (the current buffer through a save dialog).

Hotkeys (all unbound by default): `session-log-toggle`, `session-log-record-text`,
`session-log-record-cast`, `session-log-open-current`, `session-log-reveal-folder`,
`session-log-save-scrollback`.

A recording stops when you stop it, when the tab closes or when the app quits. It does **not**
resume after a restart, unless the tab matches an auto-record rule.

## Formats

**Plain text (`.log`)** - escape sequences removed. This is a line renderer, not a terminal
emulator: it applies carriage return, backspace, erase-in-line and left/right cursor moves to the
current line, so a prompt that redraws itself or a progress bar comes out as its final state.
Up/down cursor moves are ignored, so programs that paint the screen without switching to the
alternate screen leave fragments. A line is written when it is complete; lines longer than 16384
characters are cut; trailing blanks are trimmed. Optional timestamp per line.

Output is paused while a full-screen program (vim, less, htop: the alternate screen) runs, and a
note is written in its place. This can be turned off.

**asciicast v2 (`.cast`)** - raw output with timing, replays with `asciinema play`. Holds a header
and output (`o`), resize (`r`) and marker (`m`) events; input (`i`) events are never written.
Everything is recorded as is: full-screen programs included, **no redaction**.

## Redaction (plain text only, best effort)

On by default. Replaces with `[redacted]`:

- text after a password-like prompt on the same line (`Password:`, `passphrase … :`, `PIN`,
  `Verification code:`, `OTP` …)
- `Authorization: Bearer|Basic|… <value>`, `Bearer <token>`, `X-Api-Key: <value>`
- AWS access key IDs (`AKIA…`/`ASIA…`), values of `aws_secret_access_key`, `aws_session_token`,
  `SecretAccessKey`, `SessionToken`
- `-----BEGIN … PRIVATE KEY-----` blocks up to their END line
- values in `password=`, `passwd=`, `passphrase=`, `secret=`, `token=`, `api_key=`,
  `private_key=`, `access_key=` assignments (also as part of a longer name such as
  `DB_PASSWORD=`), and after `--password`, `--token`, `--secret`, `--api-key`
- the password in `scheme://user:password@host`

- the password after `-u user:` / `--user user:` on a line with `curl`
- tokens with a well-known prefix: `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`, `github_pat_`, `xoxb-`/`xoxp-`…,
  `sk-` followed by 20 or more characters

It works on whole lines, so it does not matter how output arrived in chunks. It is a safety net,
not a guarantee. Known gaps, all written as printed:

- `mysql -psecret`, `sshpass -p secret` and other short options with the secret attached or next to them
- `curl -u user:pass` when the line was wrapped or `curl` is behind an alias
- `pwd=…`, `pw=…`, `key=…` and other names that are not in the list above (`PWD=/home/…` is too
  common to touch)
- a bare token, hash or password with no recognisable prefix, and the contents of any file
- anything on a line longer than 16384 characters that straddles the cut
- a private key whose BEGIN line has other text after it, or that is printed in an unusual layout

A private key block is recognised from a BEGIN line (the marker ends the line) to its END line,
through lines that look like base64, for at most 200 lines; a line that does not fit ends the
block and is written normally. Optionally the line *after* a prompt that ended at its
colon can be redacted too; off by default, because that line is usually ordinary output.

Not applied to asciicast: events are arbitrary slices of an escape-sequence stream, and editing
them would corrupt the replay without reliably finding anything.

## Files

- Folder: `session-logs` next to Tabby's config file by default (the app's user data folder, or
  the portable data folder), or any absolute path. It is not put under Documents, which is often
  synced to a cloud drive.
- Name: template with `{profile}`, `{host}`, `{title}`, `{date}`, `{time}`; default
  `{profile}_{date}_{time}`. Every piece is cleaned (no path separators, `..`, control or
  invisible characters, reserved Windows names; capped length) and the result is always a single
  file directly inside the log folder.
- A file is always new: a taken name gets `-2`, `-3`…; an existing file or symlink is never
  written to.
- Size limit per file (50 MB by default): the recording continues in `.part2`, `.part3`… A
  rotated `.cast` part has its own header and clock, and replays from an empty screen.
- Old logs are deleted only if you set a retention time or a size limit (both off by default),
  and only files this plugin wrote: regular `.log`/`.cast` files directly in the folder that start
  with its header (`[session log] …`, or a `.cast` header carrying `"env":{"TABBY_SESSION_LOG":"1"}`).
  Other files in the folder, symlinks included, are neither counted nor deleted.
- Output waits in memory for the disk in a queue of at most 8 MB. If the disk cannot keep up, output
  is dropped and a line in the log says how much.
- A write error (disk full, permissions) stops the recording with a notice; the tab keeps working.

## Auto-record rules

Settings → Session log → Record automatically. A rule is a profile, a profile group, or a pattern
(`*`, `?`, case-insensitive) on the profile name or host. Matching tabs are recorded in the default
format from the moment they open, with the same REC mark and a notice. Adding the first rule asks
for confirmation. A rule acts only after it was confirmed on this computer: the confirmations are
kept in the app's local storage, not in the config, so rules that arrive through config sync or an
import stay inactive (the settings tab marks them "not in effect" and offers "Turn on…").

## Settings (`sessionLog`)

| Key | Default | |
|---|---|---|
| `directory` | `''` | empty: `session-logs` next to the config file |
| `format` | `text` | `text` or `cast` |
| `fileNameTemplate` | `{profile}_{date}_{time}` | |
| `timestamps` | `false` | plain text |
| `pauseInAlternateScreen` | `true` | plain text |
| `redact` | `true` | plain text |
| `redactLineAfterPrompt` | `false` | plain text |
| `maxFileSizeMB` | `50` | 0: no limit |
| `maxTotalSizeMB` | `0` | 0: never delete |
| `retentionDays` | `0` | 0: keep forever |
| `autoRecord` | `[]` | `{ type: profile\|group\|name\|host, value }`; acts only once confirmed on this computer |

## Limits

- If the app is killed or crashes, up to a quarter of a second of output and the unfinished last
  line are lost. On a normal quit or window close the queue is written out in order; if the disk
  does not take a write that is under way within 0.3 s, the rest is given up.
- After output was dropped (disk too slow) the text log assumes no full-screen program is
  running; if one still is, its redraws show up as fragments until it exits.
- The tab-header dot relies on the layout of Tabby's tab bar; the REC mark in the pane does not.
- An OSC or DCS sequence that is never terminated swallows the output after it, as it does on screen.
