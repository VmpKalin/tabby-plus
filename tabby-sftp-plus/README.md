# tabby-sftp-plus

Dual-pane SFTP browser with a transfer queue. Part of Tabby Plus; see `docs/FEATURE_AUDIT.md`.

## Safety behaviour

The server is not trusted to behave. What the browser does about it:

- **Downloads are not executable.** A downloaded file gets the server's read/write permissions
  but never its execute bits, unless "Keep execute permission on downloads" is ticked in the
  tab's toolbar (`sftpPlus.keepExecutable`, off by default).
- **Edit locally** works on a copy that only the current user can read (0600) and that never
  carries the server's permissions. If the name is one the system runs rather than shows
  (`.bat`, `.cmd`, `.exe`, `.js`, `.vbs`, `.ps1`, `.py`, `.sh`, `.command`, `.desktop`, `.jar`…,
  or a file without an extension that is executable on the server) you are asked first, with
  "Cancel" as the default. Temp copies left behind by a crash are removed at a later start,
  once they are a day old and no running window uses them.
- **Names.** A name that is empty, `.`, `..` or contains `/`, `\` or NUL is left out of a
  transfer ("Unsafe name") and cannot be edited locally. Two files that would become one local
  file (`a:b` and `a_b` on Windows, `File` and `file` on Windows and macOS) are kept apart: the
  second is numbered, `file (1)`.
- **Partial files.** `<name>.part` is created anew and private (0600 locally; owner-only on the
  server until the upload is complete) and is never written through a symbolic link. A `.part`
  that an earlier transfer of this session did not leave and that cannot be resumed is asked
  about instead of being replaced.
- **Limits.** A folder scan stops with an error beyond 200 000 items or 64 levels and can be
  stopped with the "x" next to "Scanning folders..."; a download stops when the server sends
  more than the size it announced.
- **Deleting.** The dialogs name the host and folder, count the folders that go with everything
  inside, and start on "Cancel": Enter does not delete.
- A transfer's note says "Could not set the permissions" when the server or the disk refused.
