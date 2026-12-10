# tabby-sidebar

Collapsible side column with the open terminals. Part of Tabby Plus.

The column itself is upstream's vertical tab bar (`appearance.tabsLocation: left|right`, default `left`
in this fork). This plugin adds collapsing: `SidebarService` keeps `sidebar.collapsed` in the config and
sets `sidebar-collapsed` on `<body>`; `sidebar.scss` narrows `--side-tab-width` of `app-root` and hides
everything in a tab header but its number.

Hotkey: `toggle-sidebar` (`Ctrl-Shift-B`, `⌘-Shift-B` on macOS). `state.ts` holds the pure toggle logic
and is covered by `test/state.test.ts`.
