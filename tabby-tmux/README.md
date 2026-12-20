# tabby-tmux

tmux session integration for SSH hosts and WSL. Part of Tabby Plus; see `docs/FEATURE_AUDIT.md`.

## When hosts are asked for their sessions

Listing sessions runs `tmux list-sessions` as a separate exec request over the SSH connection a tab
already has open. No new login is made, but the request is visible to the host: on a bastion with a
forced command, a session recorder or a network appliance it is run or logged like any other command.
So the plugin asks only when the answer is going to be shown:

- when the tmux sessions panel is opened or focused, every 30 seconds while it is on screen, and each
  time the switcher opens;
- never in the background: with the panel closed or behind another tab nothing is sent;
- an SSH host that answered "tmux is not installed" or with an error is not asked again on that
  connection until you press **Refresh** in the panel.

To have nothing sent unless you press **Refresh** (or create, attach, rename or kill a session), turn
background polling off in `config.yaml`:

```yaml
tmux:
  backgroundPolling: false
```

## Which machine a session is on

Hosts are told apart by user, address, port, jump host and proxy settings. That is still only a label:
two tabs with the same settings can end up on different machines (load balancer, proxy command). The
panel therefore remembers which connection a list came from. **Kill** and **Rename** go through that
connection only; when it has been closed they refuse and ask you to refresh the list first.

Kill, rename and create report success from tmux's exit status (the remote shell prints a marker after
a successful command), so a login script that prints something does not make them look failed.
