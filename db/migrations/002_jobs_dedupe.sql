-- One pending row per recurring kind (worker/registry.ts RECURRING); NULL for ordinary jobs.
alter table jobs add column dedupe_key text null;
create unique index jobs_dedupe_key_uq on jobs (dedupe_key) where dedupe_key is not null;
