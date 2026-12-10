# switcher

## Decisions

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

## Upstream patches

| File | Change | Why no extension point |
|---|---|---|
| `app/lib/cli.ts` | One more entry in the `commands` list: `ssh <target>` with a string positional `target` | The command list is a hardcoded array in the main process; `urlHandler.ts` validates `tabby-plus://` URLs against it, and `--help` is generated from it. Plugins (renderer) cannot add to it |

Not patched: `CLIEvent.argv` in `tabby-core/src/api/cli.ts` has no `target` field; the handler reads it
with a cast.

## Changelog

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

## Test plan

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

## Known gaps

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
