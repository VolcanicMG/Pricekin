-- Superuser-only, once per database, before `npm run migrate`. Idempotent.
-- Run by compose's db init (db/init-roles.sh) and by tests/globalSetup.ts. Role passwords are set
-- separately (init-roles.sh / globalSetup), never here.

create extension if not exists citext;
create extension if not exists pg_trgm;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'pricekin_migrate') then
    create role pricekin_migrate login;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'pricekin_app') then
    create role pricekin_app login;
  end if;
end
$$;

revoke create on schema public from public;
grant usage, create on schema public to pricekin_migrate;
grant usage on schema public to pricekin_app;

-- Created before the default privileges below apply, so pricekin_app gets nothing on it.
create table if not exists schema_migrations (
  name       text primary key,
  sha256     bytea not null,
  applied_at timestamptz not null default now()
);
alter table schema_migrations owner to pricekin_migrate;

-- App role: DML only on what pricekin_migrate creates; never DDL or TRUNCATE.
alter default privileges for role pricekin_migrate in schema public
  grant select, insert, update, delete on tables to pricekin_app;
alter default privileges for role pricekin_migrate in schema public
  grant usage, select on sequences to pricekin_app;
alter default privileges for role pricekin_migrate in schema public
  grant execute on functions to pricekin_app;

-- Runaway-query guards for the app role; the worker may `set local` longer for known-long jobs.
alter role pricekin_app set statement_timeout = '5s';
alter role pricekin_app set idle_in_transaction_session_timeout = '10s';
