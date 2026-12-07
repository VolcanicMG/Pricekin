-- v0.26 manual entries: things the user prices by hand (unsupported/blocked stores, in-store, no URL).
-- Private to their owner: never joined into products/listings/price_points, never in anyone else's stats.
create table manual_entries (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references users on delete cascade,
  title              text not null check (char_length(title) between 1 and 300),
  store              text not null default '' check (char_length(store) <= 100),
  url                text check (url ~ '^https?://' and char_length(url) <= 2048),
  notes              text not null default '' check (char_length(notes) <= 2000),
  target_price_cents int check (target_price_cents between 0 and 1000000000),
  created_at         timestamptz not null default now(),
  archived_at        timestamptz
);
create index manual_entries_user_idx on manual_entries (user_id, created_at, id) where archived_at is null;

create table manual_prices (
  entry_id         uuid not null references manual_entries on delete cascade,
  observed_at      timestamptz not null,
  price_cents      int not null check (price_cents between 0 and 1000000000),
  in_stock         boolean not null default true,
  list_price_cents int check (list_price_cents between 0 and 1000000000),
  note             text not null default '' check (char_length(note) <= 200),
  primary key (entry_id, observed_at)
);

-- v0.26: an owner's own price estimate for a wishlist item with no tracked price (owner → givers only).
alter table items
  add column price_cents int check (price_cents between 0 and 1000000000),
  add column price_store text check (char_length(price_store) <= 100),
  add column price_updated_at timestamptz,
  add constraint items_price_set check ((price_cents is null) = (price_updated_at is null));
