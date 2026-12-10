# sftp-plus

Dual-pane SFTP browser with a transfer queue, in the `tabby-sftp-plus` plugin.

## Decisions

### Own virtual list instead of `@angular/cdk/scrolling`
- **Context:** panes and the queue must stay responsive with thousands of rows. `app/src/plugins.ts` only shares `@angular/cdk/drag-drop` and `@angular/cdk/clipboard` with plugins, and the plugin webpack config externalises everything matching `/^@angular/`, so `@angular/cdk/scrolling` cannot be loaded from a plugin without changing the app shell.
- **Choice:** a small fixed-row-height virtual list (`src/virtualScroll.ts`, pure and unit-tested). Panes use 26 px rows, the queue 24 px rows. Mouse, keyboard and drag handlers are delegated to the viewport, components are `OnPush`, and scroll handling runs outside the Angular zone.
- **Reason:** no app-shell patch and no new dependency. Measured in a browser harness: a 4000-entry directory renders about 230 DOM nodes in the pane; 4000 queued jobs render about 130 nodes in the queue panel.

### Where the entry point lives
- **Context:** the SSH tab's own toolbar is hard-coded in `tabby-ssh/src/components/sshTab.component.pug` (not to be touched), and the app toolbar is computed once at start-up (`appRoot.getToolbarButtons`), so a command cannot appear only while an SSH tab is focused.
- **Choice:** one command `sftp-plus:open` (`src/commands.ts`). It is always present in the right toolbar and resolves the active SSH tab (also inside a split) when clicked; without an SSH tab it shows a notice. The same command is offered in the tab context menu locations when the context tab is an SSH tab, and is bound to hotkey id `sftp-plus`.
- **Reason:** the only extension points available without patching `sshTab.component.*`. The hotkey ships unbound (`hotkeys['sftp-plus']: []`) so it cannot collide with a user's bindings.

### Session sharing and lifetime
- **Context:** the browser must not log in a second time.
- **Choice:** the tab calls `sshTab.sshSession.openSFTP()` and `openExecChannel()` on the existing `SSHSession`, and holds it with `ref()` / `unref()`. It listens to `willDestroy$` and the SFTP channel's `closed$`; when either fires the remote pane is disabled, remote state is dropped, running transfers fail with "The connection was lost", the queue is paused so waiting jobs do not fail one by one, and a hint with Reconnect and Close buttons is shown. Reconnect calls the SSH tab's own `reconnect()` (unless that tab already has a new open session), then attaches to the new session and un-pauses the queue. It never authenticates by itself. If the SSH tab has been closed, only Close is possible.
- **Reason:** SSH auth and reconnect are out of scope for this area, so the existing tab keeps owning them. Side effect to know: while the SFTP tab is open its `ref()` keeps the connection alive even if the SSH terminal tab is closed.

### Transfer queue
- **Context:** upstream transfers run through `Promise.all` and platform transfer objects with no queueing.
- **Choice:** `src/queue/transferQueue.ts` is a pure class with an injected runner: states queued / active / done / failed / cancelled / skipped, configurable concurrency (default 2, 1 to 8), pause, cancel one / all, retry one / all failed, clear finished, totals, speed and ETA. A cancelled active job keeps its slot until its runner has unwound, so a retry can never overlap the run it replaces.
- **Reason:** testable without Angular, SSH or the file system (26 tests, including a 200 000 job scaling test).

### Resume: what was investigated and what is implemented
- **Context:** russh's native SFTP file handle exposes only `read(n)`, `writeAll`, `flush` and `shutdown`. There is no seek and no offset argument, so neither side can be resumed by "open and seek".
- **Findings (probe scripts against `lab-password`, OpenSSH, under Electron 43.7.0 as Node):**
  - opening with `WRITE | APPEND` appends at end of file; opening with `WRITE` without `TRUNCATE` writes from offset 0;
  - an exec channel's data stream is binary-safe: the sha256 of `tail -c +N file | head -c M` read through `openExecChannel` matched `dd | sha256sum` on the server;
  - SFTP rename over an existing file fails with `Failure`.
- **Choice:**
  - *Upload resume:* the data goes to `<name>.part`; on resume the engine stats the remote `.part`, opens it with `WRITE | APPEND` and sends the rest. If the stat fails or the remote part is larger than the source, it starts over.
  - *Download resume:* the data goes to `<name>.part` locally; on resume the engine reads the remainder through an exec channel with `tail -c +N 'path' | head -c M` in 32 MiB segments. A capability probe (`tail`, `head`, and `sha256sum` for checksums) runs once per connection; when the probe fails (no shell, no coreutils, restricted account) the download starts over and says so in the job note.
  - `.part` files are kept after a failure or cancel and renamed on success. Replacing an existing remote file goes through a temporary `.tabby-backup-<hex>` name because rename-over fails.
  - Size is always verified. sha256 (Node `crypto` locally, `sha256sum` remotely) is controlled by `sftpPlus.checksum`: `never`, `resumed` (default: only for transfers that were resumed) or `always`. A mismatch deletes the `.part`.
  - Only `.part` files created by this plugin are resumed. An arbitrary existing smaller target is treated as a conflict (overwrite / skip / rename), not as something to append to.
- **Reason:** this is the most that can be done without adding seek to russh. A pure-SFTP download resume needs a russh change, which is out of bounds.

### Remote stat goes through the native binding
- **Context:** russh's JS `SFTP.stat()` wrapper copies the native result with `Object.assign`, which drops the accessor-backed `permissions` and `mtime`; `SFTPSession.stat()` therefore reports mode 0.
- **Choice:** `src/fs/remoteFs.ts` reads `sftp.inner.stat()` (a private field of the tabby-ssh wrapper) and falls back to the public `stat()` if that shape ever changes.
- **Reason:** modes are needed for the chmod dialog, for keeping the mode when a file is overwritten and for "edit locally". Fixing the wrapper means patching russh. The fallback keeps the feature working, with mode 0, if the private field goes away.

### Remote home directory through `pwd`
- **Context:** the SFTP wrapper has no realpath, and `readlink('.')` answers `BadMessage`.
- **Choice:** the start directory comes from `pwd` on an exec channel (10 s timeout), falling back to `/`.

### Conflict handling
- **Choice:** `src/queue/conflict.ts` serialises prompts so only one dialog is open at a time and remembers "apply to all" per batch. Actions: overwrite, skip, rename (`name (1).ext`), and resume when a matching `.part` exists.

### Folder transfers
- **Choice:** `src/queue/expand.ts` walks the tree breadth-first, creates directories parents first, then queues the files. File symlinks are copied as files; directory symlinks below the top level and broken links are skipped; unreadable directories are reported and the rest continues.
- **Reason:** following nested directory links can loop forever.

### Delete and local trash
- **Choice:** recursive delete (`removeRecursive` in `src/fs/paneFs.ts`) awaits every unlink / rmdir before removing the parent. Local deletes go to the OS trash with `shell.trashItem` after one confirmation; if the trash is not available the same dialog as for remote files asks for a permanent delete.

### Edit locally
- **Choice:** `src/editLocally.ts` downloads the file through the queue into its own `fs.mkdtemp` directory under `os.tmpdir()`, opens it with the OS default app, watches the directory, debounces 1 s, and uploads through the queue with overwrite and the original mode restored. Uploads for one file never overlap. All temp directories are removed when the SFTP tab closes.

### Settings
- **Choice:** `sftpPlus.concurrency` (2), `sftpPlus.showHidden` (false), `sftpPlus.checksum` (`resumed`) through `ConfigProvider`. Concurrency and hidden files are changed in the UI; the checksum mode has no UI and is set in the config file. Nothing secret is stored or logged.

## Upstream patches

| File | Change | Why no extension point |
| --- | --- | --- |
| `tabby-ssh/src/components/sftpDeleteModal.component.ts` (line 45) | `this.sftp.unlink(file.fullPath)` became `await this.sftp.unlink(file.fullPath)` | Bug fix inside the upstream modal: the unlink was not awaited, so `rmdir` of the parent could run while files were still being removed and fail on a non-empty directory. Required by the brief. |

Nothing else outside `tabby-sftp-plus/` was changed. `tabby-ssh/src/session/sftp.ts` was not touched.

## Changelog

- Added: SFTP Plus, a dual-pane file browser (local left, remote right) opened from an active SSH tab without a second login. Toolbar button, tab context menu entry and hotkey `sftp-plus` (unbound by default).
- Added: panes with breadcrumbs and editable path, up / home / refresh, filter, sortable columns, multi-select, keyboard control (arrows, PageUp/PageDown, Home/End, Enter, Backspace, F2, Del, F5, F7, Tab, Ctrl+A), symlink markers, hidden-files toggle, Windows drive list.
- Added: upload and download of files and folders by button, F5, Enter on a remote file, drag between panes, and drop from the OS file manager onto the remote pane.
- Added: transfer queue panel with parallel limit, per-item and total progress, speed, ETA, pause, cancel, retry, clear finished, and a conflict dialog (overwrite / skip / rename / resume, apply to all).
- Added: resumable transfers through `.part` files (upload by append; download through `tail`/`head` on the server when available), size check and optional sha256 check.
- Added: rename, new folder, delete with confirmation, permissions dialog (checkboxes and octal, optional recursive), "edit locally" with upload on save. Local deletes go to the OS trash.
- Added: readable error messages for common SFTP and file system failures.
- Fixed: the built-in SFTP delete dialog could fail on folders because a file removal was not awaited.

## Test plan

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

## Known gaps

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
