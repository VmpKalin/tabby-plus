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
| 9 | `scripts/vars.mjs`, root `package.json` | Fork plugin packages added to `builtinPlugins` and to the `test:unit` glob | Build lists |

Patches made for individual features follow, grouped by area.

## Switcher, host metadata, CLI (`tabby-switcher`)

| File | Change | Why no extension point |
|---|---|---|
| `app/lib/cli.ts` | One more entry in the `commands` list: `ssh <target>` with a string positional `target` | The command list is a hardcoded array in the main process; `urlHandler.ts` validates `tabby-plus://` URLs against it, and `--help` is generated from it. Plugins (renderer) cannot add to it |

Not patched: `CLIEvent.argv` in `tabby-core/src/api/cli.ts` has no `target` field; the handler reads it
with a cast.

## Parked tabs and workspaces (`tabby-workspaces`)

| File | Change | Why no extension point |
|---|---|---|
| `tabby-core/src/services/app.service.ts` | New public `detachedTabs`, `detachTab(tab)`, `attachTab(tab, index?)`. `closeAllTabs()` also asks and destroys detached tabs. The `lastTabClosesWindow` check requires `detachedTabs` to be empty and ignores the closing of a detached tab. A destroyed tab is removed from `detachedTabs`. | Window-close and last-tab logic live in private subscribers of `AppService` and only consider `this.tabs`; a plugin can neither extend the list they use nor run before them. |
| `tabby-core/test/detachedTabs.test.mjs` (new) | 11 tests that load the real `AppService` class from source with stubbed collaborators. | - |

## Snippets (`tabby-snippets`)

None. Everything goes through existing extension points (`ConfigProvider`, `HotkeyProvider`, `CommandProvider`,
`SettingsTabProvider`) and public tab API.

## tmux (`tabby-tmux`)

| File | Change | Why no extension point |
|---|---|---|
| `tabby-ssh/src/api/interfaces.ts` | `SSHProfileOptions.tmuxSession: string \| null` | Profile options are a fixed interface |
| `tabby-ssh/src/profiles.ts` | default `tmuxSession: null` | A key needs a default to exist on the config proxy |
| `tabby-ssh/src/session/shellChannel.ts` | `remoteCommand` channel option; name normalisation, quoting, `tmux -V` probe, `resolveTmuxShellCommand`; `openShellChannelForProfile` is now async and takes an optional notice callback | The shell channel is opened by `tabby-ssh` itself; a plugin cannot choose exec over shell |
| `tabby-ssh/src/session/ssh.ts` | `openShellChannel` body only: `requestExec(options.remoteCommand)` instead of `requestShell()` when set | Same |
| `tabby-ssh/src/session/shell.ts` | `start()`: passes an exec-channel opener for the probe, prints the fallback notice after the tab's clear-on-connect, skips the initial `cd` for remote commands | Same |
| `tabby-ssh/src/components/sshProfileSettings.component.{ts,pug}` | "Attach to a tmux session" row (toggle + name) on the Advanced tab, after "Reuse session for multiple tabs" | Profile settings are one component |
| `tabby-ssh/test/tmuxShellChannel.test.ts` | new tests | |

## SFTP browser (`tabby-sftp-plus`)

| File | Change | Why no extension point |
| --- | --- | --- |
| `tabby-ssh/src/components/sftpDeleteModal.component.ts` (line 45) | `this.sftp.unlink(file.fullPath)` became `await this.sftp.unlink(file.fullPath)` | Bug fix inside the upstream modal: the unlink was not awaited, so `rmdir` of the parent could run while files were still being removed and fail on a non-empty directory. Required by the brief. |

Nothing else outside `tabby-sftp-plus/` was changed. `tabby-ssh/src/session/sftp.ts` was not touched.

## known_hosts and ssh-config import

| File | Change | Why no extension point |
|---|---|---|
| `tabby-ssh/src/session/ssh.ts` | `verifyHostKey()` body replaced by a call to `SSHKnownHostsService.verify()`; unused import of the modal removed | Host key verification is a private method of `SSHSession` |
| `tabby-ssh/src/services/sshKnownHosts.service.ts` | Rewritten: file-backed store, verification, prompt orchestration, list/forget, decision cache. `getFor()`/`store()` and the `KnownHost*` interfaces are gone (no other users in the repo) | The service was the config-backed store itself |
| `tabby-ssh/src/components/hostKeyPromptModal.component.{ts,pug}` | Rewritten as a presentational dialog with four states; no accept path for changed/revoked keys | It offered "Accept and remember" for a changed key |
| `tabby-ssh/src/config.ts` | New defaults `ssh.knownHostsFile`, `ssh.hashKnownHosts`, `ssh.configImport` | Config defaults of the plugin |
| `tabby-ssh/src/components/sshSettingsTab.component.{ts,pug}` | New sections "Known hosts" and "Hosts from ~/.ssh/config" appended | Settings page of the plugin |
| `tabby-ssh/src/components/sshProfileSettings.component.ts` | One line: jump-host list includes built-in profiles | Hard-coded filter |
| `tabby-electron/src/sshImporters.ts` | `OpenSSHImporter` is a thin wrapper around the new pure module; old conversion code removed; honours `ssh.configImport`; signature-keyed cache; `os.homedir()` | The importer is the code being fixed |
| New: `tabby-ssh/src/knownHosts/{knownHostsFormat,knownHostsStore,decisionCache}.ts`, `tabby-ssh/src/importCopy.ts`, `tabby-electron/src/sshConfigImport.ts` | Pure modules | — |

No new npm dependencies.

## SSH errors, reconnect, port forwards, 2FA form

| File | Change | Why no extension point |
|---|---|---|
| `tabby-terminal/src/api/connectableTerminalTab.component.ts` | Disconnected state machine: status line with countdown, R/Enter/Ctrl+C/Esc, Q/Ctrl+D (close), E (edit the profile), L (local terminal) handling (`sendInput` override), backoff timers cleared on destroy, hooks `getReconnectPolicy()`, `wasSessionLostUnexpectedly()`, `getReconnectTargetName()`, `lastConnectFailure` | Reconnect behaviour is hard-coded in this base class |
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

## Terminal list in a side column, import (`tabby-sidebar`, `tabby-import`)

| File | Change | Why not a plugin |
|---|---|---|
| `tabby-core/src/configDefaults.yaml` | `appearance.tabsLocation` default `top` → `left` | A plugin's config defaults cannot override a core default |
| `scripts/vars.mjs` | `tabby-sidebar`, `tabby-import` in the built-in plugin list | Build list |
| `package.json` | Both plugins in the `test:unit` glob | Test list |
| `extras/automator-workflows/*` | Renamed to "… Tabby Plus …", executable path replaced by a placeholder, signatures removed | Shipped resource |
| `tabby-electron/src/services/shellIntegration.service.ts`, `src/automator.ts` (new) | Fill the placeholder on install; refresh on start on macOS | Lives in the platform plugin |

## Application menu, hotkey hints

| File | Change | Why not a plugin |
|---|---|---|
| `app/lib/app.ts` | `app:set-menu` IPC, validated action menus between the application menu and Window; fallback Edit/View until a window reports | The menu is owned by the main process |
| `tabby-core/src/services/hotkeys.service.ts` | Public `trigger(id)` | `emitHotkeyOn` is private |
| `tabby-core/src/components/appRoot.component.{ts,pug}`, `src/hotkeyLabel.ts` (new), `src/api/index.ts` | Toolbar tooltips with the hotkey; helper exported | Toolbar is rendered by core |
| `tabby-electron/src/appMenu.ts`, `services/appMenu.service.ts` (new), `src/index.ts` | Menu layout and service; one constructor parameter and one call | Needs the IPC renderer of the platform plugin |

## SSH keep-alive default

| File | Change | Why not a plugin |
|---|---|---|
| `tabby-ssh/src/profiles.ts` | Default `keepaliveCountMax` 10 → 3 | Profile defaults live in the SSH plugin |

## Servers from host files (`tabby-hosts`)

| File | Change | Why not a plugin |
|---|---|---|
| `tabby-electron/src/index.ts`, `src/sshImporters.ts` | Export `OpenSSHImporter`, `sshConfigEnvironment` and the SSH config converter | The converter belongs to the platform plugin; a copy would drift |
| `tabby-ssh/src/session/ssh.ts`, `session/agentIdentities.ts` (new) | `init()` offers a configured key to the agent only if the agent holds it | Session internals |
| `tabby-core/src/services/hotkeys.service.ts` | `trigger()` takes the focus out of a text field first | `hotkey$` is silent while an input has the focus |
| `scripts/vars.mjs`, root `package.json` | `tabby-hosts` in the plugin list and test glob | Build list |
| `scripts/build-macos.mjs` | With `ADHOC_SIGN=1` and no certificate, an `afterPack` step signs the app ad hoc before the dmg/zip are made | Build script; unsigned apps do not start on Apple silicon |
| `tabby-terminal/src/middleware/oscProcessing.ts` | A reported working directory with control characters is ignored | Security review: the value is later typed into a shell |
| `tabby-local/src/cli.ts`, `tabby-terminal/src/cli.ts` | Confirmation for `run` / `paste`: Cancel is the default button | Security review |
| `tabby-electron/src/services/shellIntegration.service.ts` | Executable path quoted in the Windows registry command | The fork's install path has a space |
| `tabby-electron/src/sshConfigImport.ts` | `restricted` mode for configurations that are not the user's own: no ProxyCommand, forwarding, wide `Include` | Used by `tabby-hosts` for added files |
| `tabby-ssh` (known hosts, auth, shell, multiplexer, host key dialog, keyboard-interactive panel) | Fixes listed in `docs/SECURITY_REVIEW.md` | Security review |
| `tabby-ssh/src/index.ts` | Exports `ForwardedPort`, `describeSSHError`, `formatSSHError` | `tabby-tunnels` starts forwards and classifies errors without a tab |
| `tabby-ssh/src/session/ssh.ts` | Public `refuseChangedHostKey` (default false) honoured in `verifyHostKey()` before authentication; public getter `hostKeyChanged` | A tunnel must refuse a changed key even with verification switched off; tabs are unchanged |
| `tabby-core/src/services/homeBase.service.ts` | "GitHub" and "Report a problem" open this repository; new `openChangelog()` and `openUpstream()` | Hard-coded upstream URLs |
| `tabby-settings/src/components/settingsTab.component.pug` | About block: name "Tabby Plus", no update button, no Discord, changelog instead of upstream release notes, "Based on Tabby"; analytics and automatic-update toggles removed | Template literals; both toggles do nothing in the fork |
| `tabby-core/src/components/{welcomeTab,startPage,titleBar}.component.pug` | Name shown as "Tabby Plus"; analytics toggle removed from the welcome page | Template literals |
| `tabby-core/src/forkBranding.ts` (new), `tabby-core/src/services/locale.service.ts` | Translations are loaded with "Tabby" replaced by "Tabby Plus", except "Tabby Web" and strings that mean upstream | Editing the English strings would lose their translations in every language |
| `app/lib/app.ts` | Help menu: this repository, its issues, "Based on Tabby"; tray tooltip uses the product name | Hard-coded upstream website and name |
| `tabby-electron/src/services/hostWindow.service.ts`, `tabby-web/src/services/hostWindow.service.ts`, `tabby-auto-sudo-password/src/decorator.ts`, `tabby-ssh/src/session/ssh.ts` | Default window title, paste hint and X11 message say Tabby Plus | Literals outside the translation files |
| `tabby-electron/src/services/shellIntegration.service.ts` | No longer deletes the "Open Tabby here" / "Paste path into Tabby" registry keys | They belong to an installed upstream Tabby |
| `app/package.json`, `electron-builder.yml`, `CODE_OF_CONDUCT.md` | Description, repository, author, copyright line, conduct contact | Upstream's project data |
| `tabby-core/src/components/splitTab.component.ts` | Recovering a split drops the ratio of a pane that does not come back; a split with nothing to recover is not saved | Private recovery code; upstream's `splice(i, 0)` removes nothing |
| `locale/ru-RU.po`, `README.ru-RU.md` (deleted), `tabby-core/src/services/locale.service.ts`, `electron-builder.yml`, links in `README.*.md`, `.all-contributorsrc` | Russian removed; an unknown saved language counts as "Automatic" | Built-in list. When a merge reports the deleted files as changed upstream, keep them deleted |
| `tabby-ssh/src/session/ssh.ts`, `session/proxyCommand.ts` (new) | The proxy command runs as our child process behind a loopback socket instead of `russh.SshTransport.newCommand` | The native transport misses the end of the command in a race, hides its error output and does not stop it |
| `tabby-local/src/api.ts`, `tabby-local/src/session.ts` | `LocalShellHook`: plugins may add environment variables to a local shell before it starts | The environment is built inside `Session.start()` |
| `tabby-core/src/components/splitTab.component.scss`, `splitTabSpanner.component.scss` | A 2px line between panes and a frame around the active pane | The component styles are upstream's; the divider was a 10% tint |
