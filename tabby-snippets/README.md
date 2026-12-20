# tabby-snippets

Named command snippets with variables for Tabby Plus: pick one from a fuzzy picker and it is typed at
the prompt of the focused terminal, or run straight away.

## Using it

| | Windows / Linux | macOS |
|---|---|---|
| Open the picker | `Ctrl-Shift-X` | `⌘-Shift-S` |
| Do the default action (insert) | `Enter` | `Enter` |
| Do the other action (run) | `Ctrl-Enter` or `Shift-Enter` | `⌘-Enter` or `Shift-Enter` |

The hotkey is `snippets` in **Settings → Hotkeys** ("Show snippets"). The picker is also behind the `{…}`
toolbar button, the terminal's right-click menu ("Snippets…") and the command palette.

- **Insert** puts the text at the prompt without pressing Enter, so you can still edit it.
- **Run** does the same and presses Enter.
- Which of the two plain `Enter` does is a setting; the modifier always does the other one. Clicking a row
  with Ctrl/Cmd/Shift held works the same way.
- The picker searches the name, tags, group, command text and description. All words have to match. Names,
  tags and groups also match by letters in order (`dkl` finds "Docker logs").
- The snippet goes to the focused pane of a split tab (the right-clicked one when opened from the context
  menu). With **Send to all panes of the tab** on, every terminal pane of that tab gets it. A split tab in
  "focus all panes" mode also gets it in every pane. Whenever more than one pane is going to receive the
  snippet, the picker says how many at the bottom.
- Holding `Enter` down does nothing after the first press: a key that repeats neither picks a snippet nor
  confirms the variables dialog.

Snippets are managed in **Settings → Snippets**: add, edit, duplicate, delete, move up and down, group,
import and export.

## Variables

Values are inserted exactly as typed: no quoting or escaping is added. Put the placeholder inside quotes
in the snippet if the value may contain spaces.

| Write | Meaning |
|---|---|
| `{{name}}` | Asks for a value. |
| `{{name:default}}` | Asks, pre-filled with `default`. Everything after the first `:` is the default, so it may contain `:` and `\|` (`{{url:http://localhost:8080}}`). |
| `{{env\|dev\|staging\|prod}}` | Asks with a drop-down. The first choice is pre-selected. Choices may contain `:`; an empty choice is allowed (`{{force\|\|-f}}`). |
| `{{!token}}` | Secret: asked with a password field every time, masked in the preview, never remembered or written anywhere. Cannot have a default or choices. |
| `{{password}}`, `{{api_token}}` | A name containing `pass`, `secret`, `token`, `key`, `otp` or `pwd` (any case) is treated as secret without the `!`: masked field, never remembered. With a default or a choice list it stays a normal field, but is not remembered either. |
| `{{@host}}` | Host of the focused terminal's profile (SSH, Telnet); this computer's name for a local shell. |
| `{{@user}}` | User name of the SSH session; your own account for a local shell. |
| `{{@cwd}}` | Working directory of the focused terminal, when the shell reports it. |
| `{{@clipboard}}` | Clipboard text. |
| `{{@cwd:/tmp}}` | A built-in with a fallback for when it is not available. |

Rules:

- A name starts with a letter or `_` and continues with letters, digits, `_` and `-`. Names are
  case-sensitive. Spaces around the parts are ignored: `{{ port : 22 }}` is `{{port:22}}`.
- A name used several times is asked for once. Only one place needs to carry the default or the choices
  (`ssh -p {{port:22}} … # port {{port}}`); two different ones are an error. If any use is marked `!`, the
  variable is secret everywhere.
- Built-ins are filled in without asking. One that could not be read (no directory reporting on the remote
  shell, empty clipboard, no user in the profile) uses its fallback, and without a fallback is asked for
  like a normal variable.
- What a built-in brings in is not under your control: the clipboard holds whatever was copied last, and
  the working directory is reported by the program running in the terminal. So the dialog with the preview
  is shown, even when there is nothing to ask, if a filled-in value contains line breaks or other control
  characters (shown as `␛` and the like), and always before a snippet with `{{@clipboard}}` is **run**.
  A reported working directory that contains control characters is never used: `{{@cwd}}` then takes its
  fallback or is asked for.
- All variables of a snippet are asked for in one dialog with a live preview of the command. `Enter`
  does the action chosen in the picker, `Ctrl/⌘-Enter` the other one, `Esc` cancels.
- The last values are remembered per snippet (not secrets, not built-ins, nothing whose name looks like
  a secret). This can be turned off.
- A default cannot contain `}}`, a choice cannot contain `|`, and leading/trailing spaces of defaults and
  choices are dropped.

### Literal `{{ }}`

A placeholder is only recognised when `{{` is followed by a letter, `_`, `@` or `!`. Anything else is left
alone, so the Go templates used with docker and kubectl need nothing special:

```
docker ps --format '{{.Names}}\t{{.Status}}'
docker inspect -f '{{ .State.Status }}' {{container}}
```

Template actions that do start with a letter (`{{end}}`, `{{range .items}}`, `{{json .}}`, GitHub's
`${{ github.sha }}`) would be taken for a variable or reported as a mistake. Put a backslash in front of
the braces to keep them: `\{{end}}` is sent as `{{end}}`.

```
kubectl get pods -o go-template='{{- range .items}}{{.metadata.name}}{{"\n"}}\{{end}}'
```

| Write | Sent |
|---|---|
| `{{.Names}}`, `{{ .ID }}`, `{{"x"}}`, `{{- .x }}` | unchanged |
| `\{{name}}` | `{{name}}` |
| `\\{{name}}` | `\` followed by the value of `name` |
| `C:\Users\\{{user}}\Desktop` | `C:\Users\anna\Desktop` |
| `\\\\{{server}}\share` | `\\nas\share` |
| `${HOME}`, `{a,b}`, `awk '{print $1}'`, `C:\dir\file` | unchanged |

Backslashes only mean something directly in front of `{{`: there, two give one backslash and a single one
makes the braces literal. Everywhere else they are passed through untouched. So a Windows path with a
placeholder right after a backslash needs that backslash doubled.

### Mistakes are reported

A snippet with one of these is not sent; the editor shows the same messages while you type:

- `{{}}` (no name), `{{name` (never closed)
- `{{my var}}`, `{{a.b}}`, `{{range .Items}}` (not a valid name: escape it with `\{{` if it is meant literally)
- `{{@hostname}}` (unknown built-in), `{{@host|a|b}}` (choices on a built-in)
- `{{!token:abc}}` (default on a secret), `{{env|}}` (empty choice list)
- `{{port:22}} … {{port:2222}}` (two different definitions)

## Multi-line snippets

Line breaks are sent the way a paste is: when the program in the terminal has turned bracketed paste on
(current bash, zsh and fish do) and **Settings → Terminal → Bracketed paste** is enabled, the whole text
arrives as one block and nothing runs until Enter. If bracketed paste is not active, inserting
a multi-line snippet asks first, because every line except the last would run immediately.
Trailing line breaks of a snippet are ignored; "Run" adds exactly one Enter.

## Per-host snippets

A snippet can be limited to hosts and/or profiles in its editor:

- **Only for hosts**: patterns like in `ssh_config`, e.g. `*.prod.example.com, db?, root@*, !bastion`.
  `*` and `?` are wildcards, patterns are separated by commas or spaces, `!pattern` excludes, case does not
  matter. A pattern with `@` is compared with `user@host`, others with the host only. The host is the one
  in the tab's profile, exactly as written there (an alias stays an alias).
- **Only for profiles**: tick the profiles.

With both set, matching either is enough. Such a snippet is listed first ("For this terminal") when the
focused terminal matches, and hidden otherwise; **Snippets scoped to other hosts → Show them last** keeps
them visible. The scope is taken from the tab's profile: an `ssh` typed inside a local shell is not seen.

## Storage and secrets

Snippets live in `config.yaml` under `snippets:` as **plain text** and travel with config sync and
exports. Do not put passwords, tokens or keys in a snippet's text: use `{{!name}}`, which is asked for on
every use and never written to the config, to the remembered values or to a log. That is where the
protection ends: the value is typed into the terminal like the rest of the command, so an inserted secret
is visible at the prompt, and a command that is run can end up in the shell's history file and in the
process list of the remote machine.

```yaml
snippets:
  defaultAction: insert        # or run
  sendToAllPanes: false
  scopeMode: filter            # or rank
  rememberValues: true
  groups: [Docker, Kubernetes]
  items:
    - id: 7d0c…                # any unique string
      name: Tail container logs
      command: docker logs -f --tail {{lines:200}} {{container}}
      group: Docker
      tags: [logs]
      scope:
        hostPattern: '*.prod.example.com'
        profileIds: ['ssh:custom:web-1:…']
hotkeys:
  snippets: [Ctrl-Shift-X]
```

Remembered variable values are kept in the window's local storage, not in the config, in plain text.
Secrets and variables named like one (see the table above) are not kept there.

## Import / export

**Settings → Snippets → Options** exports all snippets to a JSON file and imports one. Importing adds the
file's snippets to yours; a snippet with the same name, group and command as an existing one is skipped,
so importing a file twice is harmless. A file that is not valid (wrong types, missing name or command,
newer format version) is rejected as a whole with the position of the problem; unknown fields are ignored.

```json
{
  "format": "tabby-plus-snippets",
  "version": 1,
  "groups": ["Docker"],
  "snippets": [
    { "name": "Tail container logs", "command": "docker logs -f {{container}}", "group": "Docker", "tags": ["logs"] }
  ]
}
```

A bare list `[ { "name": …, "command": … } ]` is accepted too.

## Examples

No snippets are created for you. Some to start from:

```
docker logs -f --tail {{lines:200}} {{container}}
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
docker exec -it {{container}} {{shell|sh|bash}}
kubectl -n {{namespace:default}} get pods -o wide
kubectl -n {{namespace:default}} logs -f deploy/{{deployment}} --since={{since|10m|1h|24h}}
kubectl config use-context {{context|dev|staging|prod}}
journalctl -u {{unit}} -f -n {{lines:100}}
ssh -L {{port:5432}}:localhost:{{port}} {{@user}}@{{@host}}
curl -H "Authorization: Bearer {{!token}}" https://{{@host}}/api/{{path:health}}
tar czf /tmp/{{name:backup}}.tgz -C {{@cwd}} .
cd C:\Projects\\{{project}}
git commit -m "{{@clipboard}}"
```

## Development

The logic is in `src/core` (no Angular or Tabby imports) and tested in `test/` with `yarn test:unit`.
