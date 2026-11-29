-- v0.8 saved searches (catalog). Matches become watches (wishlist) tagged with their source search.
create table saved_searches (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users on delete cascade,
  q            text not null check (length(q) between 1 and 200),
  max_cents    int null check (max_cents is null or max_cents between 0 and 1000000000),
  ai_discovery boolean not null default false,
  last_run_at  timestamptz null,
  next_run_at  timestamptz not null default now(),
  created_at   timestamptz not null default now()
);
create index saved_searches_due_idx on saved_searches (next_run_at);
create index saved_searches_user_idx on saved_searches (user_id, created_at);

create table saved_search_hits (
  saved_search_id uuid not null references saved_searches on delete cascade,
  product_id      uuid not null references products on delete cascade,
  first_seen_at   timestamptz not null default now(),
  primary key (saved_search_id, product_id)
);

alter table watches add column source_search_id uuid null references saved_searches on delete set null;
