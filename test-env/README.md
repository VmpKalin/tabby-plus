# SSH test lab

A throw-away set of SSH servers for testing Tabby Plus by hand and from scripts.

> **Test only.** Every password, private key, host key and TOTP secret in this directory is published
> in the repository on purpose. Ports bind to `127.0.0.1` only. Never reuse any of it and never expose
> the lab to a network.

## Start / stop

```bash
docker compose -f test-env/docker-compose.yml up -d --build
docker compose -f test-env/docker-compose.yml ps
docker compose -f test-env/docker-compose.yml down -v      # stop and delete
```

First start takes a minute or two (two hosts generate a 300 MB file for the SFTP resume test).

## Hosts and accounts

| Alias | Address | User | Auth | Notes |
|---|---|---|---|---|
| `lab-jump` | 127.0.0.1:2201 | `jumper` | key `keys/id_jump` | Jump host. Also on the internal `back` network |
| `target` | `target:22` via `lab-jump` | `dev` | password `target-pass` | **Not reachable from the host.** tmux, 300 MB `~/files/large.bin` |
| `jump2` | `jump2:22` via `lab-jump` | `jumper2` | key `keys/id_ed25519` | Second hop |
| `target2` | `target2:22` via `jump2` | `deep` | password `target2-pass` | Two-hop chain, each hop with its own auth |
| `lab-password` | 127.0.0.1:2202 | `test` | password `test-pass` | tmux, 300 MB `~/files/large.bin` |
| `lab-key` | 127.0.0.1:2203 | `keyuser` | key only | Accepts `id_ed25519`, `id_rsa`, `id_ecdsa`, `id_ed25519_passphrase` (passphrase `test-passphrase`) |
| `lab-totp` | 127.0.0.1:2204 | `totpuser` | keyboard-interactive: password `totp-pass`, then TOTP | PAM + google-authenticator, secret `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` |
| `lab-kbdmulti` | 127.0.0.1:2205 | `multi` | keyboard-interactive, 2 prompts in round 1 (`multi-pass`, `123456`), 1 prompt in round 2 (`yes`) | asyncssh server; prints a line and exits |

Every OpenSSH host has `tmux` and, in the user's home: `files/hello.txt`, `files/many/` (4000 files, for
listing performance) and an empty `upload/`.

Current TOTP code:

```bash
python3 test-env/totp.py
```

## Using it from the command line

`ssh_config` has an alias for everything above (run from the repository root):

```bash
ssh -F test-env/ssh_config lab-key
ssh -F test-env/ssh_config target      # through the jump host; password target-pass
ssh -F test-env/ssh_config target2     # two hops
```

The same file is a good input for the `~/.ssh/config` importer: it has a `Host lab-*` wildcard block,
`ProxyJump` chains, `LocalForward` and `DynamicForward`.

## Testing a changed host key

The `keyonly` host can be restarted with a different host key:

```bash
KEYONLY_HOSTKEY=keyonly_rotated docker compose -f test-env/docker-compose.yml up -d keyonly
# expected: the connection is blocked with a "host key changed" warning
docker compose -f test-env/docker-compose.yml up -d keyonly     # back to the original key
```

## Host key fingerprints

```bash
for f in test-env/hostkeys/*.pub test-env/kbd-multi/host_key.pub; do ssh-keygen -lf "$f"; done
```

## Simulating a dropped connection

```bash
docker compose -f test-env/docker-compose.yml restart password   # kills sessions; tmux sessions are lost too
docker network disconnect test-env_front test-env-password-1     # drop the link, sessions and tmux survive
docker network connect    test-env_front test-env-password-1     # restore it (re-publish: restart is not needed)
```

For the tmux re-attach test use the network disconnect/connect pair, or kill only the client's `sshd`
child inside the container: `docker compose exec password pkill -f 'sshd: test@'`.
