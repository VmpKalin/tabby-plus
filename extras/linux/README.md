# "Open Tabby Plus here" for Linux file managers

Each of these runs `tabby-plus open <folder>`. If Tabby Plus is already running, the folder opens
as a new tab in that window; otherwise the app starts first.

They need `tabby-plus` on the `PATH`. The deb, rpm and pacman packages put it there. For the
AppImage or the tar.gz, create a link once:

```bash
mkdir -p ~/.local/bin
ln -s /path/to/tabby-plus.AppImage ~/.local/bin/tabby-plus
```

In an installed package the files below are in `/opt/Tabby Plus/resources/extras/linux/`; in the
source tree they are in `extras/linux/`. The commands assume you are in that directory.

## GNOME Files (Nautilus)

```bash
mkdir -p ~/.local/share/nautilus/scripts
install -m 755 "nautilus/Open in Tabby Plus" ~/.local/share/nautilus/scripts/
```

Right-click a folder (or the empty area of a folder) → **Scripts → Open in Tabby Plus**. The
Scripts submenu only appears once the scripts folder has something in it; restart Files with
`nautilus -q` if it does not show up. Set `TABBY_PLUS_BIN` in the script to use another binary.

## KDE Plasma (Dolphin)

```bash
mkdir -p ~/.local/share/kio/servicemenus
install -m 755 kde/tabby-plus-here.desktop ~/.local/share/kio/servicemenus/
```

The file has to be executable, or Plasma 6 ignores it. On Plasma older than 5.85 the directory is
`~/.local/share/kservices5/ServiceMenus/` instead. The entry appears in the context menu of folders
and of the folder background.

## Cinnamon (Nemo)

```bash
mkdir -p ~/.local/share/nemo/actions
install -m 644 nemo/*.nemo_action ~/.local/share/nemo/actions/
```

One action is for a selected folder, the other for the folder background.

## Xfce (Thunar)

Thunar keeps custom actions in one shared file, so add it by hand: **Edit → Configure custom
actions… → +**

- Name: `Open Tabby Plus here`
- Command: `tabby-plus open %f`
- Appearance Conditions: tick **Directories** only

## Uninstall

Delete the files you copied (and the Thunar action).
