<h1 align="center">Tabby Plus</h1>

<p align="center">
A terminal and SSH session manager for people with many servers.<br>
A fork of <a href="https://github.com/Eugeny/tabby">Tabby</a> with a server list, a global switcher, snippets, a two-pane SFTP browser and tmux support.
</p>

<p align="center"><img src="docs/media/tabby-plus.gif" alt="A 30 second tour of Tabby Plus" width="800"></p>

<p align="center"><a href="docs/media/tabby-plus.mp4">The same tour as a video (MP4, 4 MB)</a></p>

> Tabby Plus is not affiliated with or supported by the Tabby project. Please do not report issues with this
> build upstream. It installs side by side with Tabby: separate application ID, settings and data.

## What it adds to Tabby

### Every server from your host files

Point the Servers panel at `~/.ssh/config`, an Ansible inventory, `/etc/hosts` or a plain list of addresses.
It lists every server, filters as you type and connects on Enter, through jump hosts where the file says so.
The files are read, never rewritten, and the list follows them when they change.
"Check availability" tries the SSH port of each server, only when you ask.

![The Servers panel with two host files and the result of an availability check](docs/media/servers.png)

### One search for everything

The switcher finds open tabs, saved hosts, servers from host files, recent folders and tmux sessions.

![The switcher finding a tab and two hosts for "db"](docs/media/switcher.png)

### Snippets with variables

Commands with placeholders: defaults, drop-downs, values taken from the session (host, user, folder), and
secrets that are asked for every time and never written anywhere.

![A snippet asking for its variables, with a preview of the command](docs/media/snippets.png)

### Two-pane SFTP

Local files on one side, the server on the other. Transfers go through a queue with pause, resume and
retry, and everything works from the keyboard.

![The SFTP browser after an upload](docs/media/sftp.png)

### A changed host key stops the connection

A server whose key differs from the one in `known_hosts` is never accepted with one click. The connection
is blocked until you remove the old key yourself in the settings.

![The dialog that blocks a connection to a server with a changed key](docs/media/host-key.png)

### And also

- **Tabs in a column on the left**, which collapses to a narrow strip.
- **tmux**: list the sessions of a server, attach, create, rename and kill them.
- **Workspaces and parked tabs**: save a set of tabs and open it again later; put a tab aside without closing its session.
- **Import a running terminal** from another terminal application, with its folder and, where the shell keeps one, its history.
- **Environments**: production tabs are red with a `PROD` badge, and a dangerous command there asks before it runs.
- **Command blocks**: command lines stand out from their output, with no setup. With shell integration (automatic in local zsh): jump between prompts, copy the output of one command, see status and duration, get a notification when a long command ends in another tab. Markdown, JSON, diffs, tables, HTTP and logs get a coloured label; a click on it shows the output rendered in a side pane.
- **Tunnels**: saved SSH port forwards with a switch, without keeping a terminal tab open.
- **Triggers**: a regular expression on output highlights the line or raises a notification.
- **Quick select**: label every URL, address, path and hash on screen and copy one with two key presses.
- **Session log**: record a tab's output to a text file or an asciinema recording.
- **A full macOS menu bar** and the hotkey of each button in its tooltip.
- SSH fixes: a dead link is reported after about 15 seconds; a key that the SSH agent does not hold no longer breaks the login.

![Two SSH panes next to the tab column](docs/media/terminal.png)

![The same window with the tab column collapsed](docs/media/collapsed.png)

| Action | macOS | Windows and Linux |
|---|---|---|
| Servers | `⌘⇧L` | `Ctrl+Shift+L` |
| Switcher | `⌃⇧Space` | `Ctrl+Shift+Space` |
| Snippets | `⌘⇧S` | `Ctrl+Shift+X` |
| SFTP browser | `⌘⇧Y` | `Ctrl+Shift+Y` |
| tmux sessions | `⌘⇧M` | `Ctrl+Shift+M` |
| Import a terminal | `⌘⇧O` | `Ctrl+Shift+O` |
| Collapse the tab column | `⌘⇧B` | `Ctrl+Shift+B` |
| Quick select | `⌘⇧G` | `Ctrl+Shift+G` |

All hotkeys can be changed in Settings → Hotkeys. [CHANGELOG.md](CHANGELOG.md) has the full list of differences
from Tabby, and each plugin has its own README (`tabby-hosts`, `tabby-switcher`, `tabby-snippets`,
`tabby-sftp-plus`, `tabby-tmux`, `tabby-workspaces`, `tabby-sidebar`, `tabby-import`, `tabby-environments`,
`tabby-blocks`, `tabby-tunnels`, `tabby-triggers`, `tabby-quickselect`, `tabby-session-log`).

## Status

This started as a personal tool and is shared as it is.

- **macOS (Apple silicon)**: built, installed and used daily.
- **Windows and Linux**: packages are built on GitHub (x64), but nobody has installed and tried them yet.
- There is no release yet. Packages come from the `Packages` workflow (see below) or from your own build.
- Nothing is signed with a paid certificate, so macOS and Windows warn on first start.
- Automatic updates and crash reporting are switched off, so an installed copy does not learn about fixes: watch the repository.
- Environments, command blocks, tunnels, triggers, quick select and the session log are new and so far checked by tests and code review only: they have not been used in the running application yet.
- The fork's code has had one security review: [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) lists what was found, what was fixed and what is still open.
- Known problems are listed in [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md). One to know before you rely on it:
  the encrypted vault is Tabby's, and its key derivation is weaker than it should be. The details and the
  proposed fix are in [docs/FEATURE_AUDIT.md](docs/FEATURE_AUDIT.md).

## Packages and the first start

The [`Packages` workflow](.github/workflows/packages.yml) builds a Windows installer and portable zip, Linux
packages (deb, rpm, pacman, AppImage, tar.gz) and a macOS dmg and zip for Apple silicon. It is started by hand;
the results are attached to the workflow run under *Artifacts* (GitHub asks you to sign in to download them).

There is no Apple Developer ID or Windows certificate behind these packages, so both systems stop the first start:

- **macOS.** The application carries an ad hoc signature: enough for Apple silicon to run it, not enough for
  Gatekeeper to trust a download. Open it once, close the warning, then go to System Settings → Privacy &
  Security and press *Open Anyway*. Or take the download mark off yourself:

  ```bash
  xattr -dr com.apple.quarantine "/Applications/Tabby Plus.app"
  ```

- **Windows.** SmartScreen shows "Windows protected your PC": press *More info*, then *Run anyway*.

Only do this for a package you got from this repository's own workflow runs or built yourself.

## Build and run

You need Node.js 22, Yarn 1 and a C/C++ toolchain; [docs/FORK.md](docs/FORK.md) has the full list for each system.

```bash
yarn
```

```bash
yarn run build
```

```bash
yarn start
```

To package and install on macOS:

```bash
node scripts/prepackage-plugins.mjs && CSC_IDENTITY_AUTO_DISCOVERY=false node scripts/build-macos.mjs
```

```bash
sh scripts/install-macos-local.sh
```

## Documents

- [docs/FORK.md](docs/FORK.md): building, and how the fork follows upstream
- [docs/UPSTREAM_PATCHES.md](docs/UPSTREAM_PATCHES.md): every change made to Tabby's own packages
- [docs/DECISIONS.md](docs/DECISIONS.md): why things are the way they are
- [docs/TEST_PLAN.md](docs/TEST_PLAN.md): what was tested and how
- [promo/README.md](promo/README.md): how the pictures and the video on this page are made

The pictures show an invented environment: the servers, addresses and files in them do not exist.
The `README.*.md` files in other languages are Tabby's own and describe Tabby.

## Credits and licence

Tabby Plus is built on [Tabby](https://github.com/Eugeny/tabby) by Eugene Pankov and its contributors.
Nearly all of the terminal, the SSH client and the application itself is their work. If you want a
supported terminal with releases for every system, use Tabby.

MIT, the same as Tabby. See [LICENSE](LICENSE).
