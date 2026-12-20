# tabby-workspaces

Parked tabs and named multi-tab workspaces. Part of Tabby Plus; see `docs/FEATURE_AUDIT.md`.

- **Parked tabs** (`services/parkedTabs.service.ts`): a top-level tab is detached with
  `AppService.detachTab` (core patch) so it keeps running without a tab header. The list is kept in
  localStorage (`workspacesParkedTabs`) as recovery tokens and restored lazily after a restart.
- **Workspaces** (`services/workspaces.service.ts`): named sets of sanitised recovery tokens in
  `config.workspaces.saved`, with an optional start-up command per pane.
- `model/` holds the pure logic (token sanitising, workspace validation, parked-list state) and is what
  `test/*.test.ts` covers; run with `yarn test:unit`.

Config keys: `workspaces.saved`, `workspaces.restoreParkedEagerly`, `workspaces.notifyOnParkedProcessExit`.
Hotkeys: `park-tab`, `unpark-tab`, `parked-tabs`, `save-workspace`, `open-workspace`.

## What is stored, and what is typed for you

- A working directory that contains control characters (a line break, an escape sequence) is not saved
  and not used when read back: the directory is reported by whatever runs in the terminal, and it ends
  up in a `cd`.
- **Parked tabs** are written to the window's local storage without anything that looks like a
  credential (password, passphrase, token, API key, in any depth, including environment variables) and
  without login scripts, the same as saved workspaces. The terminal contents are kept. When a parked tab
  is re-created after a restart, what was left out is taken from the profile as it is now. The stored
  entry is removed as soon as the tab is unparked or closed, and the whole list when "recover tabs" is
  turned off.
- **Start-up commands** of a workspace are typed into the pane followed by Enter once its shell has gone
  quiet. They are *not* typed:
  - into a pane that attaches to a tmux session (the text would go to whatever runs in that session); the
    editor offers no command field for such a pane;
  - when you have already pressed a key in that pane (pasted text is not noticed);
  - when the pane's shell was not ready 2 minutes after it started, or the pane was never shown for
    5 minutes.

  In the last two cases a notification shows the command instead.
- The workspace picker, the switcher and **Settings → Workspaces** say how many commands opening
  a workspace will run ("3 tabs, 5 panes, runs 2 command(s)").
