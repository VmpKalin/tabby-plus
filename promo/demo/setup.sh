#!/bin/bash
# Demo environment for screenshots: throw-away SSH servers in Docker and a made-up home folder.
# Nothing of the person running it gets into the pictures. All names, addresses and data are invented.
#   promo/demo/setup.sh up | down
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DEMO=${DEMO_DIR:-/private/tmp/tabby-plus-demo}
IMAGE=tabby-plus-demo
NAMES="bastion web-1 web-2 db-1 worker-1"

down () {
    for name in $NAMES; do docker rm -f "demo-$name" >/dev/null 2>&1 || true; done
    docker network rm tabby-plus-demo >/dev/null 2>&1 || true
}
down
[ "${1:-up}" = down ] && exit 0

docker build -q -t "$IMAGE" "$ROOT/test-env" >/dev/null
docker network create --subnet 10.20.0.0/24 tabby-plus-demo >/dev/null

start () { # name ip hostkey [docker options]
    local name=$1 ip=$2 key=$3; shift 3
    docker run -d --name "demo-$name" --hostname "$name" --network tabby-plus-demo --ip "$ip" "$@" \
        -v "$ROOT/test-env/keys:/lab/keys:ro" -v "$ROOT/test-env/hostkeys:/lab/hostkeys:ro" \
        -e LAB_USER=deploy -e LAB_AUTH=key -e LAB_HOSTKEY="$key" "$IMAGE" >/dev/null
}
start bastion 10.20.0.2 jump -p 127.0.0.1:2301:22
start web-1 10.20.0.11 keyonly
start web-2 10.20.0.12 target
start db-1 10.20.0.21 jump2
start worker-1 10.20.0.31 target2
for name in $NAMES; do
    # sshd starts last, once the account is set up
    until docker exec "demo-$name" pgrep -x sshd >/dev/null; do sleep 0.5; done
    docker exec -i "demo-$name" bash -s < "$ROOT/promo/demo/server.sh"
done

HOME_DIR=$DEMO/home
rm -rf "$DEMO"
mkdir -p "$HOME_DIR/.ssh" "$HOME_DIR/infra" "$HOME_DIR/projects/shop-api/src" "$HOME_DIR/projects/shop-web" "$DEMO/config" "$DEMO/userdata"
install -m 600 "$ROOT/test-env/keys/id_ed25519" "$HOME_DIR/.ssh/id_ed25519"
cp "$ROOT/test-env/keys/id_ed25519.pub" "$HOME_DIR/.ssh/"
cp "$ROOT/promo/demo/ssh_config" "$HOME_DIR/.ssh/config"
cp "$ROOT/promo/demo/staging.ini" "$HOME_DIR/infra/staging.ini"
printf '%s\n' 'PROMPT="%F{blue}%~%f %F{magenta}❯%f "' 'export CLICOLOR=1 LSCOLORS=ExGxcxdxCxegedabagacad' 'unset HISTFILE' > "$HOME_DIR/.zshrc"
touch "$HOME_DIR/.hushlogin"
known () { printf '%s %s\n' "$1" "$(cut -d' ' -f1,2 "$ROOT/test-env/hostkeys/$2.pub")" >> "$HOME_DIR/.ssh/known_hosts"; }
known 203.0.113.10 jump; known 10.20.0.11 keyonly; known 10.20.0.12 target; known 10.20.0.21 jump2
# A different key than the server has: shows the "host key changed" block
known 10.20.0.31 password

cd "$HOME_DIR/projects/shop-api"
printf '{\n  "name": "shop-api",\n  "version": "2.14.0"\n}\n' > package.json
printf 'services:\n  api:\n    build: .\n    ports: ["8080:8080"]\n' > docker-compose.yml
for f in server orders payments health; do echo "export const ${f} = true" > "src/$f.ts"; done
head -c 48000000 /dev/zero > release-2.14.0.tar.gz
printf '# shop-api\n' > README.md
cp "$ROOT/promo/demo/config.yaml" "$DEMO/config/config.yaml"
echo "Demo home: $HOME_DIR"
