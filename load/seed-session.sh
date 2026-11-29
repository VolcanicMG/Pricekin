#!/usr/bin/env bash
# Seeds an active throwaway user + session in the compose db and prints the raw token (k6 SESSION).
# Only the sha256 is stored, like the app does (H4). Run from the repo root.
set -euo pipefail
id="load-$(date +%s%N)"
token="$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')"
docker compose exec -T db psql -U postgres -d pricekin -v ON_ERROR_STOP=1 -q -At <<SQL >/dev/null
with u as (
  insert into users (email, display_name, password_hash, status)
  values ('${id}@load.invalid', 'Load ${id}', 'x', 'active') returning id
)
insert into sessions (token_hash, user_id, expires_at)
select sha256(convert_to('${token}', 'UTF8')), id, now() + interval '1 day' from u;
SQL
echo "$token"
