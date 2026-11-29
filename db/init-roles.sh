#!/bin/sh
# Postgres image first-boot hook (docker-entrypoint-initdb.d): bootstrap + role passwords from env.
set -eu
: "${PRICEKIN_MIGRATE_DB_PASSWORD:?required}"
: "${PRICEKIN_APP_DB_PASSWORD:?required}"

psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /pricekin/bootstrap.sql
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -v migrate_pw="$PRICEKIN_MIGRATE_DB_PASSWORD" -v app_pw="$PRICEKIN_APP_DB_PASSWORD" <<'SQL'
alter role pricekin_migrate password :'migrate_pw';
alter role pricekin_app password :'app_pw';
SQL
