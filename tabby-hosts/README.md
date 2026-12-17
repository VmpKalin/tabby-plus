# tabby-hosts

"Servers from host files": point Tabby Plus at any file that lists servers, see them grouped by file and
open an SSH tab with one click. Part of Tabby Plus. Hotkey `servers` (`⌘-Shift-L` / `Ctrl-Shift-L`).

Recognised by content:

| Format | Example |
|---|---|
| SSH client config (with `Include`, `ProxyJump`) | `Host web` / `HostName 10.0.0.5` |
| `/etc/hosts` | `10.0.0.5 web1 web1.local` (loopback, broadcast and `0.0.0.0` entries are left out) |
| Ansible inventory, INI or YAML | groups, `:children`, `:vars`, `web[01:20]`, `ansible_host/port/user/…key_file`, `ProxyJump` in the SSH arguments |
| Plain list, one server per line | `10.0.0.5`, `deploy@10.0.0.6:2222 Build server`, `db1, 10.0.0.7` |

Files are read, never written. Passwords in inventories are not read. `group_vars`/`host_vars` folders,
dynamic inventories and Jinja templates are not evaluated.

- `model/`: pure logic (formats, profiles, defaults, port probe), covered by `test/`.
- `services/hostFiles.service.ts`: the list of files (`hostFiles.sources` in the config) and their content.
- `importer.ts`: makes the servers SSH profiles, so the switcher finds them and they can be jump hosts.
- `components/serversTab.component.*`: the panel.
