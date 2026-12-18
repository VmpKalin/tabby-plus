#!/bin/bash
# Starts the application on the demo home folder made by setup.sh, with the debugging port capture.mjs uses.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DEMO=${DEMO_DIR:-/private/tmp/tabby-plus-demo}
rm -rf "$DEMO/userdata"; mkdir -p "$DEMO/userdata"
cp "$ROOT/promo/demo/config.yaml" "$DEMO/config/config.yaml"
eval "$(ssh-agent -s)" >/dev/null
trap 'kill "$SSH_AGENT_PID"' EXIT
ssh-add -q "$DEMO/home/.ssh/id_ed25519"
cd "$ROOT"
# The mock keychain keeps the operating system from asking about the real one
env HOME="$DEMO/home" ZDOTDIR="$DEMO/home" TZ=UTC TABBY_DEV=1 TABBY_PLUS_USER_DATA_DIR="$DEMO/userdata" TABBY_CONFIG_DIRECTORY="$DEMO/config" \
    node_modules/.bin/electron app --use-mock-keychain --remote-debugging-port=9333
