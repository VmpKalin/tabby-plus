# Patches to upstream packages

Every change to a file that exists in Eugeny/tabby is listed here. Everything else in the fork is new
files or new packages. When merging upstream, these are the only places conflicts can appear.

| # | File | Change | Why there is no extension point |
|---|---|---|---|
| 1 | `app/lib/branding.ts` (new) + `app/lib/index.ts` | Import branding first; app ID, URL scheme and error title come from it | App identity is set in the main-process entry point |
| 2 | `app/lib/urlHandler.ts`, `app/lib/window.ts`, `app/lib/app.ts`, `app/lib/cli.ts` | Use `URL_SCHEME` / `PRODUCT_NAME` instead of literals | Literals |
| 3 | `app/lib/sentry.ts` | Sentry only with `TABBY_PLUS_SENTRY_DSN` | Hard-coded DSN |
| 4 | `tabby-electron/src/services/updater.service.ts` | Update checks disabled (`UPDATES_URL = null`) | Hard-coded upstream feed |
| 5 | `tabby-electron/src/services/shellIntegration.service.ts` | Registry keys/labels renamed to `TabbyPlus` / "Open Tabby Plus here" | Hard-coded keys |
| 6 | `build/installer.nsh` | Uninstaller removes the fork's keys only; legacy Squirrel uninstall removed | Installer script |
| 7 | `electron-builder.yml` | `appId`, `productName`, artifact names, URL scheme, Linux package/executable name | Packaging config |
| 8 | `tabby-core/src/services/homeBase.service.ts`, `tabby-core/src/configDefaults.yaml` | Anonymous usage analytics never sent; default off | Hard-coded upstream Mixpanel token |
