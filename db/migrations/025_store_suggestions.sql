-- v0.31 "Find other stores": one AI lookup a user asked for on a product, and the links Pricekin itself read and
-- matched to that product. Private to the requester; never joined into listings (Track goes through the v0.30
-- "Add another store" path). Rows go after 7 days; the per-user and per-instance daily caps count them.
create table store_searches (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users on delete cascade,
  product_id  uuid not null references products on delete cascade,
  state       text not null default 'pending' check (state in ('pending', 'searching', 'checking', 'done', 'failed', 'cancelled')),
  found       int not null default 0 check (found between 0 and 8),
  checked     int not null default 0 check (checked between 0 and 8),
  unmatched   int not null default 0 check (unmatched between 0 and 8),
  fail_reason text check (fail_reason in ('ai', 'search', 'refused', 'interrupted')),
  created_at  timestamptz not null default now(),
  -- set when the job takes it (pending -> searching); a run past the job's time box died with its worker
  started_at  timestamptz
);
create index store_searches_user_idx on store_searches (user_id, created_at);
create index store_searches_created_idx on store_searches (created_at);

create table store_suggestions (
  id          uuid primary key default gen_random_uuid(),
  search_id   uuid not null references store_searches on delete cascade,
  url         text not null check (url ~ '^https?://' and char_length(url) <= 2048),
  store       text not null check (char_length(store) between 1 and 60),
  price_cents int not null check (price_cents >= 0),
  in_stock    boolean not null,
  matched_on  text not null check (matched_on in ('gtin', 'model', 'title')),
  created_at  timestamptz not null default now()
);
create index store_suggestions_search_idx on store_suggestions (search_id);
