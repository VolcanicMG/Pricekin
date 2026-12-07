-- v0.30 item-form link preview: what one fresh read of a pasted page found, for the user who asked, kept a day.
-- Never joined to listings/products: a preview can't say anything about the shared catalog.
create table link_previews (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users on delete cascade,
  url         text not null check (url ~ '^https?://' and char_length(url) <= 2048),
  state       text not null default 'pending' check (state in ('pending', 'ready', 'failed')),
  title       text check (char_length(title) <= 300),
  price_cents int check (price_cents >= 0),
  in_stock    boolean,
  category    text check (char_length(category) <= 100),
  image_id    uuid references product_images on delete set null,
  image_done  boolean not null default false,
  fail_reason text,
  created_at  timestamptz not null default now()
);
create index link_previews_user_idx on link_previews (user_id, created_at);
create index link_previews_created_idx on link_previews (created_at);

-- v0.30 "Add another store": the user's own say-so that a listing sells this product. Per user only: it shows the
-- listing on that product's page and in that user's deal stats, for them alone; the listing itself is untouched.
create table user_store_links (
  user_id    uuid not null references users on delete cascade,
  product_id uuid not null references products on delete cascade,
  listing_id uuid not null references listings on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, product_id, listing_id)
);
create index user_store_links_listing_idx on user_store_links (listing_id);
