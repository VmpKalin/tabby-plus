# Tabby Plus — fork notes

Tabby Plus is a personal fork of [Tabby](https://github.com/Eugeny/tabby) (MIT, © Eugene Pankov and contributors).
It adds a global switcher, parked tabs, tmux integration, snippets, a dual-pane SFTP browser and stricter
`known_hosts` handling. New functionality lives in separate plugin packages; the few changes to upstream
packages are listed in [UPSTREAM_PATCHES.md](UPSTREAM_PATCHES.md).

## How the fork is kept apart from an installed Tabby

| Thing | Upstream | Fork | Where |
|---|---|---|---|
| Product name | Tabby | Tabby Plus | `app/lib/branding.ts`, `electron-builder.yml` |
| App ID / AppUserModelID | `org.tabby` | `org.tabbyplus` | same |
| User data / config dir | `%APPDATA%\tabby`, `~/.config/tabby`, `~/Library/Application Support/tabby` | `…\tabby-plus` | `app/lib/branding.ts` |
| URL scheme | `tabby://` | `tabby-plus://` | `app/lib/branding.ts`, `electron-builder.yml` |
| Explorer context-menu keys | `…\shell\Tabby` | `…\shell\TabbyPlus` | `tabby-electron/src/services/shellIntegration.service.ts`, `build/installer.nsh` |
| Linux package / binary | `tabby` | `tabby-plus` | `electron-builder.yml` |
| Crash reporting | upstream Sentry | off (opt-in via `TABBY_PLUS_SENTRY_DSN`) | `app/lib/sentry.ts` |
| Auto-update | upstream releases | off | `tabby-electron/src/services/updater.service.ts` |

The single-instance lock, `config.yaml`, the vault and the user plugins directory all derive from the user
data directory, so the two apps can run side by side. `TABBY_CONFIG_DIRECTORY` still overrides the config
location, as upstream. To rename the fork, edit `app/lib/branding.ts` and the matching keys in
`electron-builder.yml`.

## Prerequisites

- Node.js 20+ (22 used for development), Yarn 1.x (`npm i -g yarn@1`)
- A C/C++ toolchain for native modules: Visual Studio Build Tools 2022 with "Desktop development with C++"
  on Windows, Xcode CLT on macOS, `build-essential` on Linux
- Python 3 (node-gyp)
- Linux only: `sudo apt install libfontconfig-dev libsecret-1-dev libarchive-tools libnss3 libatk1.0-0 libatk-bridge2.0-0 libgdk-pixbuf2.0-0 libgtk-3-0 libgbm1 cmake`
- `git describe --tags` must work (the version comes from it), so fetch upstream tags: `git fetch upstream --tags`

## Build and run

```bash
yarn                 # installs root, app/ and every plugin package, rebuilds native modules for Electron
yarn run build       # typings + all packages (production webpack)
yarn start           # run from the checkout in dev mode (TABBY_DEV=1, DevTools open)
```

For iterative work run `yarn watch` in one terminal and `yarn start` in another; reload the window with
Ctrl+Shift+R after webpack finishes.

Dev mode uses the same `tabby-plus` user data directory as an installed build. To isolate it:

```bash
TABBY_CONFIG_DIRECTORY=/tmp/tabby-plus-dev yarn start
```

## Checks

For a test run that must not touch the copy in daily use, give it its own data and config folders:

```bash
TABBY_PLUS_USER_DATA_DIR=/tmp/tp-data TABBY_CONFIG_DIRECTORY=/tmp/tp-config yarn start
```


```bash
yarn lint
yarn test:unit       # core/terminal/electron unit tests + fork plugin tests
yarn test:ssh-term   # tabby-ssh tests
```

Both test commands need Node 22 first on `PATH` (they use `--experimental-strip-types`); with Node 20 they
fail before running any test. The manual checklist and recorded results are in [`TEST_PLAN.md`](TEST_PLAN.md).

## Packaging

Run a normal build first, then:

```bash
node scripts/prepackage-plugins.mjs
node scripts/build-windows.mjs     # on Windows  -> dist/tabby-plus-<ver>-setup-x64.exe (NSIS) + portable zip
node scripts/build-linux.mjs       # on Linux    -> deb, rpm, pacman, AppImage, tar.gz
node scripts/build-macos.mjs       # on macOS    -> dmg/zip (unsigned unless signing env vars are set)
```

Native modules (`node-pty`, `russh`, `keytar`, …) are compiled for the host platform, so each installer has
to be built on its own OS (or in CI: the `Packages` workflow, `.github/workflows/packages.yml`, builds unsigned packages for all three
when started by hand; it needs a `v*` tag in the repository because the version comes from `git describe --tags`).
Set `ARCH=arm64` for ARM builds. Builds are unsigned unless the signing variables used by the scripts are set.

### Unsigned macOS builds on Apple Silicon

Without a signing identity the packaged app has no valid signature and macOS kills it at launch (exit 137).
For local use, sign a copy ad hoc. Copy it out of any iCloud/Desktop-synced folder first, or `codesign`
refuses with "resource fork, Finder information, or similar detritus not allowed":

```bash
scripts/install-macos-local.sh
```

The script copies the app to `/Applications`, signs it and deletes the copy in `dist/`. Do not keep
packaged `.app` bundles anywhere else: macOS lists every bundle it finds, so each copy appears as one
more "Tabby Plus" in Launchpad and Spotlight (and a `dist/` inside an iCloud-synced folder gains
"Tabby Plus 3.app"-style duplicates on top).

The `.dmg` and `.zip` in `dist/` contain the unsigned app, so they need the same step after installing.

## Linux file managers

"Open Tabby Plus here" entries for Nautilus, Dolphin, Nemo and Thunar are in [`extras/linux/`](../extras/linux/README.md).
They call `tabby-plus open <folder>` and have not been run on Linux yet.

## Adding a plugin package

1. Create `tabby-<name>/` with `package.json` (keyword `tabby-builtin-plugin`), `tsconfig.json`,
   `tsconfig.typings.json`, `webpack.config.mjs` and `src/index.ts` exporting an `NgModule` as default.
   Copy an existing small package such as `tabby-linkifier` as a template.
2. Add the name to `builtinPlugins` in `scripts/vars.mjs` (drives install, build, typings, packaging) and
   to the root `tsconfig.json` paths if other packages import it.
3. Unit tests go in `tabby-<name>/test/*.test.ts` and are picked up by `yarn test:unit`.

## Syncing with upstream

Remotes: `upstream` = `https://github.com/Eugeny/tabby.git`, `origin` = your own fork (add it once you
have one). The fork's branch is `main`; upstream's is `master`.

```bash
git fetch upstream --tags
git checkout main
git merge upstream/master        # merge, not rebase: keeps fork history stable
# resolve conflicts — they can only occur in the files listed in docs/UPSTREAM_PATCHES.md
yarn && yarn run build && yarn lint && yarn test:unit && yarn test:ssh-term
```

After a merge, re-check every entry in `UPSTREAM_PATCHES.md` (each lists the file and the reason) and
re-run the manual checklist in `TEST_PLAN.md` for the areas upstream touched.

## GitHub files that differ from upstream

Upstream's `.github/workflows/build.yml`, `release.yml`, `docs.yml`, `FUNDING.yml`, `stale.yml` and
`dependabot.yml` are deleted here: they sign, publish and deploy with upstream's accounts, and the donation
links are upstream's. The fork has `ci.yml` (tests and lint on pushes to `main` and on pull requests) and
`packages.yml` (unsigned packages, by hand). When a merge from upstream reports these files as
"deleted by us", keep them deleted (`git rm <file>`), and carry over to `ci.yml`/`packages.yml` whatever
build step changed.
