#!/bin/sh
# Pricekin wrapper for the SearXNG image: a fresh server.secret_key on every boot (it only signs SearXNG's own UI
# cookies, which nothing here uses), kept in tmpfs, never on disk or in git, no operator step. Validated, then handed to
# SearXNG as SEARXNG_SECRET before the image's own entrypoint runs. Same file for the bundled and standalone setups.
set -eu
SEARXNG_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
case "$SEARXNG_SECRET" in
  *[!0-9a-f]*) echo "pricekin: generated secret key is not hex; refusing to start" >&2; exit 1 ;;
esac
if [ "${#SEARXNG_SECRET}" -ne 64 ]; then
  echo "pricekin: generated secret key is not 64 hex characters; refusing to start" >&2
  exit 1
fi
export SEARXNG_SECRET
exec /usr/local/searxng/entrypoint.sh "$@"
