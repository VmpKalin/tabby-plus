# tabby-switcher

Global fuzzy switcher over tabs, panes, hosts, workspaces, folders and tmux sessions; profile tags,
notes and favourites; `tabby-plus ssh <alias>`. Part of Tabby Plus; see `docs/FEATURE_AUDIT.md`.

## Using it

`Ctrl-Shift-Space` (Settings → Hotkeys → "Switcher") opens the list. Type any words; each has to
match somewhere in the row (title, host, folder, detail, tags, note, user, port, group).

| Key | Action |
|---|---|
| ↑ ↓ PageUp PageDown | move |
| Enter | switch to it, or open it if it is not running |
| Ctrl/Cmd-Enter | open a new one even if one is running |
| Ctrl/Cmd-D | toggle favourite (rows that belong to a saved profile) |
| Ctrl/Cmd-E | tags, note & favourite… |
| Esc | close |

Start the query with `t:` (tabs and panes), `h:` (saved profiles), `f:` (recent folders),
`x:` (tmux), `w:` (workspaces) or `p:` (parked tabs) to narrow the list.

## Adding a source from another plugin

```ts
import { SwitcherItem, SwitcherSourceProvider } from 'tabby-switcher'

@Injectable({ providedIn: 'root' })
export class MySource extends SwitcherSourceProvider {
    changed$ = this.cacheUpdated           // optional: an open switcher re-reads getItems()
    getItems (): SwitcherItem[] { … }      // synchronous, from a cache
    refresh (): void { … }                 // optional: called (not awaited) when the switcher opens
}

// in the NgModule
{ provide: SwitcherSourceProvider, useExisting: MySource, multi: true }
```

`getItems()` runs on every open and has to return at once: the whole switcher has 100 ms. Set
`profileId` on an item to get the favourite/tags actions on its row, and `activateNew` to give
Ctrl-Enter a meaning.

## Layout

- `src/ranking.ts`, `src/sshTarget.ts`, `src/recentFolders.ts`, `src/profileMeta.ts`: pure logic, unit tested in `test/`
- `src/services/tabTracker.service.ts`: per-tab cache of cwd, foreground process and last activity
- `src/sources/`: the built-in sources (tabs and panes, saved profiles, recent folders)
- `src/cli.ts`: `tabby-plus ssh <target>`
