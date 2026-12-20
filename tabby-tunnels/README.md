# tabby-tunnels

Saved SSH port forwards with an on/off switch, for example "Postgres on staging through the
bastion → `localhost:15432`", without keeping a terminal tab open for it.

## Using it

* **Tunnels…** in the toolbar (command `tunnels:show`, hotkey id `tunnels`, unbound by default)
  opens the quick list: every tunnel with its switch, state, and a button that copies its address.
* **Settings → Tunnels** is where tunnels are created, edited and deleted, where forwards that are
  already defined on SSH profiles can be saved as tunnels, and where reconnecting is tuned.
* `tunnels:stop-all` (hotkey id `tunnels-stop-all`) switches everything off.

A tunnel has a name, an SSH profile, a type (local `-L`, remote `-R`, dynamic SOCKS `-D`), a
listening address and port, a target host and port, and two switches: start with the app, and
reconnect when the connection drops. Both are off by default.

## How it connects

A tunnel uses tabby-ssh's own `SSHSession`, the class behind every SSH tab, with the profile as it
is: jump hosts, proxy settings, keys, agent, saved password. Host key verification and
authentication run inside `SSHSession.start()`; this plugin adds no way around them. The unknown
host key question, the password and passphrase prompts are the same dialogs a tab shows. The
server's own questions (keyboard-interactive: a one-time code, say), which a tab shows inside the
terminal, appear in a dialog that hosts the same panel.

* Tunnels of one profile share one SSH connection. If a tab of that profile is open and the
  profile allows connection sharing, the tunnel uses the tab's connection, and the other way round.
* Switching off the last tunnel closes the connection unless a tab still uses it.
* A changed host key blocks the tunnel. This also holds when host key verification is switched off
  in the SSH settings: a tab then connects with a warning, a tunnel does not run.
* A local port that is taken is an error. Another port is never chosen.
* Reconnecting, when enabled for a tunnel, waits 2, 4, 8 … seconds (capped) and gives up after five
  attempts by default. It happens only after a dropped connection or an unreachable server, never
  after a failed or cancelled login or a host key problem.
* Forwards configured on the profile start with its connection, as they do for a tab. A tunnel that
  describes the same forward shows as on and leaves it alone when switched off.

## What is stored

`tunnels.items` in the config: the fields above and nothing else. No passwords, keys or codes;
unknown fields are dropped when the list is read.

A listening address other than loopback (`0.0.0.0`, `::`, a LAN address, a host name) needs the
"Allow connections from other machines" box ticked on that tunnel, and is refused at start without it.

## Tests

    node --import ./scripts/test-register.mjs --test "tabby-tunnels/test/*.test.ts"
