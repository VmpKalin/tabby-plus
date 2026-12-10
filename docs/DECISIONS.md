# Decisions

One entry per decision: context, choice, reason. Newest at the bottom.

## D1 — Local clone first, GitHub fork later
**Context:** The task says "fork Tabby". Creating a repository under the owner's GitHub account is a public, outward-facing action.
**Choice:** Work in a local clone with `upstream` pointing at Eugeny/tabby and the fork's branch named `main`. No GitHub repository is created and nothing is pushed.
**Reason:** Everything else can proceed without it; publishing is the owner's call. Adding `origin` later is one command.

## D2 — Branding in one module, userData set explicitly
**Context:** Electron derives the user-data directory, single-instance lock and app name from `app/package.json` `name`. Renaming the package would touch many files.
**Choice:** `app/lib/branding.ts` calls `app.setName('Tabby Plus')` and `app.setPath('userData', <appData>/tabby-plus)` before anything else reads them; packaging overrides the package name via `extraMetadata.name`.
**Reason:** Smallest diff against upstream, and a rename is a one-file change.

## D3 — Separate URL scheme and Explorer registry keys
**Context:** Upstream registers `tabby://` and `HKCU\Software\Classes\…\shell\Tabby`.
**Choice:** The fork uses `tabby-plus://` and `…\shell\TabbyPlus`; the NSIS uninstaller only removes the fork's keys and no longer runs upstream's legacy Squirrel uninstaller.
**Reason:** Installing or removing the fork must never change an installed Tabby.

## D4 — Upstream crash reporting and auto-update are off
**Context:** Upstream builds report to the author's Sentry project and update from Eugeny/tabby releases.
**Choice:** Sentry initialises only when `TABBY_PLUS_SENTRY_DSN` is set; update checks are disabled until the fork has its own release feed.
**Reason:** A modified build should not send crash reports to upstream, and an upstream update would replace the fork.

## D5 — No usage analytics
**Context:** Upstream sends `freshInstall`/`launch` events to the author's Mixpanel project when "anonymous usage data" is on (the default).
**Choice:** The fork never sends them (`FORK_ANALYTICS_DISABLED`) and the setting defaults to off.
**Reason:** Launches of a modified build should not be counted in upstream's statistics, and a personal tool needs no telemetry.
