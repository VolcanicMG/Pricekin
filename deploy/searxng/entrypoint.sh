#!/bin/sh
# Pricekin wrapper for the SearXNG image: generates server.secret_key on first boot into the `searxng_secret` named
# volume (never committed, no operator step) and hands it to SearXNG as SEARXNG_SECRET, then runs the image's own
# entrypoint. Same file for the bundled service and a standalone server (deploy/searxng/compose.yml).
set -eu
f=/var/lib/pricekin-searxng/secret_key
if [ ! -s "$f" ]; then
  umask 077
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$f.tmp"
  mv "$f.tmp" "$f"
fi
SEARXNG_SECRET=$(cat "$f")
export SEARXNG_SECRET
exec /usr/local/searxng/entrypoint.sh "$@"
