-- v0.9 / V8-4: per-search daily cap on AI-discovery tracks, enforced in the DB so restarts and run-now can't reset it.
alter table saved_searches
  add column discovered_on date null,
  add column discovered_count int not null default 0 check (discovered_count between 0 and 5);
