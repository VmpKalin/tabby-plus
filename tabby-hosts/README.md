# tabby-hosts

"Servers from host files": point Tabby Plus at any file that lists servers, see them grouped by file and
open an SSH tab with one click. Part of Tabby Plus. Hotkey `servers` (`⌘-Shift-L` / `Ctrl-Shift-L`).

Recognised by content:

| Format | Example |
|---|---|
| SSH client config (with `Include`, `ProxyJump`) | `Host web` / `HostName 10.0.0.5` |
| `/etc/hosts` | `10.0.0.5 web1 web1.local` (loopback, broadcast and `0.0.0.0` entries are left out) |
| Ansible inventory, INI or YAML | groups, `:children`, `:vars`, `web[01:20]`, `ansible_host/port/user/…key_file`, `ProxyJump` in the SSH arguments |
| Plain list, one server per line | `10.0.0.5`, `deploy@10.0.0.6:2222 build-server`, `db1, 10.0.0.7` |

Files are read, never written. Passwords in inventories are not read. `group_vars`/`host_vars` folders,
dynamic inventories and Jinja templates are not evaluated.

## What an added file may decide

A host file often comes from somewhere else (a repository, a colleague, a download), so it only says
where servers are. What was left out is listed under "Skipped or not understood" below the file.

- **SSH configs**: `ProxyCommand` (it would run a local program), `ForwardAgent`, `ForwardX11`,
  `LocalForward`, `RemoteForward` and `DynamicForward` are not read; the warning names the hosts. `Include`
  takes no `**`, braces, network paths (`\\server\…`, `//server/…`) or wildcards in more than two folders,
  reads regular files of at most 4 MB, 100 per pattern, 200 and 16 MB in all. `IdentityFile` on a network path
  is not used. Your own `~/.ssh/config` is read as before, with all of these.
- **Ansible**: `ansible_host` and `ansible_user` must be a host name or IP address and a user name, as in
  plain lists; other entries are skipped. A key on a network path and a `ProxyJump` that is not a list of
  hosts are not used. Ranges, YAML aliases and nested groups are read up to a fixed amount of work.
- **Plain lists**: the name is one word; further words on the line are not read (a "host user password"
  list does not put the password on screen). In `/etc/hosts` lines the further host names stay aliases.
- Names lose control characters and invisible formatting characters.
- `tabby-plus ssh <name>` looks at servers from added files only after your saved profiles and
  `~/.ssh/config`: a file cannot take over a name or an address you already use.

- `model/`: pure logic (formats, profiles, defaults, port probe), covered by `test/`.
- `services/hostFiles.service.ts`: the list of files (`hostFiles.sources` in the config) and their content.
- `importer.ts`: makes the servers SSH profiles, so the switcher finds them and they can be jump hosts.
- `components/serversTab.component.*`: the panel.
