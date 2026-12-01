-- v0.17: AI discovery for saved searches suggests checked pages instead of auto-tracking them.
-- The owner confirms (Track) or dismisses; a decided URL is never suggested again for that search.
create table saved_search_suggestions (
  id              uuid primary key default gen_random_uuid(),
  saved_search_id uuid not null references saved_searches on delete cascade,
  url             text not null check (length(url) between 1 and 2048),
  title           text not null check (length(title) between 1 and 300),
  retailer        text not null check (length(retailer) between 1 and 255),
  price_cents     int not null check (price_cents between 0 and 2000000000),
  in_stock        boolean not null,
  external_id     text null check (external_id is null or length(external_id) <= 64),
  image_id        uuid null references product_images on delete set null,
  status          text not null default 'new' check (status in ('new', 'tracked', 'dismissed')),
  checked_at      timestamptz not null default now(),
  unique (saved_search_id, url)
);
create index saved_search_suggestions_new_idx on saved_search_suggestions (saved_search_id, checked_at) where status = 'new';
