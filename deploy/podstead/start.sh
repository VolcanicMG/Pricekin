#!/usr/bin/env bash
# Podstead entrypoint (server mode, linked Postgres). Phase 1 uses the superuser DATABASE_URL to bootstrap roles and
# migrate; phase 2 re-execs with only the low-privilege pricekin_app URL. Never prints a URL or a password.
set -euo pipefail
cd "$(dirname "$0")/../.."

for v in APP_KEY APP_ORIGIN DATABASE_URL PRICEKIN_MIGRATE_DB_PASSWORD PRICEKIN_APP_DB_PASSWORD; do
  if [ -z "${!v:-}" ]; then
    echo "pricekin: required variable $v is not set (see README, Deploy on Podstead)" >&2
    exit 1
  fi
done
unset APP_KEY_FILE

# Superuser phase: idempotent bootstrap (extensions, roles, grants) + role passwords; prints the two derived URLs.
URLS="$(node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import pg from 'pg';

const { DATABASE_URL, PRICEKIN_MIGRATE_DB_PASSWORD: mpw, PRICEKIN_APP_DB_PASSWORD: apw } = process.env;
const client = new pg.Client({ connectionString: DATABASE_URL });
try {
  await client.connect();
  await client.query(readFileSync('db/bootstrap.sql', 'utf8'));
  // ALTER ROLE takes no bind parameters: build the statements server-side with %L quoting.
  const { rows: [s] } = await client.query(
    "select format('alter role pricekin_migrate password %L', $1::text) as m, format('alter role pricekin_app password %L', $2::text) as a",
    [mpw, apw],
  );
  await client.query(s.m);
  await client.query(s.a);
} catch (err) {
  console.error(`pricekin: database bootstrap failed (${err.code ?? err.name})`);
  process.exit(1);
} finally {
  await client.end().catch(() => {});
}
const as = (user, password) => {
  const u = new URL(DATABASE_URL);
  u.username = user;
  u.password = password;
  return u.href;
};
console.log(as('pricekin_migrate', mpw));
console.log(as('pricekin_app', apw));
JS
)"
MIGRATE_URL="${URLS%%$'\n'*}"
APP_URL="${URLS#*$'\n'}"
unset URLS

DATABASE_URL_MIGRATE="$MIGRATE_URL" npm run migrate

# The app and worker run as pricekin_app only: PID 1's environment must not hold superuser or migrate credentials.
export DATABASE_URL="$APP_URL"
exec env -u DATABASE_URL_MIGRATE -u PRICEKIN_MIGRATE_DB_PASSWORD -u PRICEKIN_APP_DB_PASSWORD bash deploy/podstead/run.sh
