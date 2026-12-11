# tabby-import

"Import a terminal from another application": lists the shells that run in other terminal applications
and opens a tab with the same shell in the same folder. Part of Tabby Plus.

A running process cannot be handed from one terminal to another, so the program in the foreground of
the other terminal stays there; the user is told so after the import.

- `model/sessions.ts`: pure logic (parsing `ps`, `lsof` and the Windows process list, picking one shell
  per terminal, leaving out this application's own tabs), covered by `test/sessions.test.ts`.
- `model/scrollback.ts`: the AppleScript that reads a Terminal.app tab's buffer and the sanitising/rendering of that text, covered by `test/scrollback.test.ts`.
- `services/externalTerminals.service.ts`: runs the system tools and opens the tab.

Hotkey: `import-terminal` (unassigned by default).
