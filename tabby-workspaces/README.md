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
