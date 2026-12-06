#!/usr/bin/env bash
# Runs the web app and the worker in one container. When either exits, stops the other and exits with its code
# (Podstead restarts the container). TERM/INT go to both.
set -uo pipefail
cd "$(dirname "$0")/../.."

node_modules/.bin/next start -H 0.0.0.0 -p "${PORT:-3000}" &
web=$!
# Same command as `npm run worker`, without npm in between so signals reach it directly.
node_modules/.bin/tsx --conditions=react-server worker/index.ts &
worker=$!

stop() { kill -TERM "$web" "$worker" 2>/dev/null || true; }
trap 'stop; wait; exit 143' TERM INT

wait -n
code=$?
stop
wait
# Either one exiting is a failure, even with 0, so Podstead restarts the container.
exit $(( code == 0 ? 1 : code ))
