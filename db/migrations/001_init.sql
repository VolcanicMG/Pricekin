-- 001_init: full v1 schema (contract docs/teamup/pricekin.md, "Schema" + v0.3 amendments).
-- Runs as pricekin_migrate after db/bootstrap.sql (extensions citext + pg_trgm, roles, default privileges).

-- ───────────── platform ─────────────

create table users (
  id                  uuid primary key default gen_random_uuid(),
  email               citext not null unique check (char_length(email) <= 254),
  display_name        text not null check (char_length(display_name) between 1 and 80),
  password_hash       text,  -- null once deleted (v0.3: anonymize, never hard delete)
  role                text not null default 'member' check (role in ('admin', 'member')),
  status              text not null default 'pending' check (status in ('active', 'pending', 'suspended', 'deleted')),
  tz                  text not null default 'UTC',
  totp_secret_enc     bytea,
  totp_enabled        boolean not null default false,
  totp_last_step      bigint,
  recovery_codes_hash bytea[],
  created_at          timestamptz not null default now(),
  password_changed_at timestamptz not null default now(),
  invited_via         bytea,  -- invites.token_hash (FK added after invites exists)
  check (status = 'deleted' or password_hash is not null)
);
create index users_status_idx on users (status, created_at);

create table sessions (
  token_hash   bytea primary key check (octet_length(token_hash) = 32),
  id           uuid not null default gen_random_uuid() unique,  -- public handle (MySession.id)
  user_id      uuid not null references users on delete cascade,
  created_at   timestamptz not null default clock_timestamp(),
  last_seen_at timestamptz not null default clock_timestamp(),
  expires_at   timestamptz not null,
  step_up_at   timestamptz,
  totp_pending boolean not null default false,
  ip_prefix    text,
  ua           text check (char_length(ua) <= 512)
);
create index sessions_user_idx on sessions (user_id);
create index sessions_expires_idx on sessions (expires_at);

-- Lost on crash by design: throttle state is cheap to rebuild and hot to write.
create unlogged table login_throttle (
  key          text primary key,  -- 'ai:<userId>|<ipPrefix>' (hard lock) or 'a:<userId>' (delay only)
  fails        int not null default 0 check (fails >= 0),
  locked_until timestamptz,
  updated_at   timestamptz not null default now()
);
create index login_throttle_updated_idx on login_throttle (updated_at);

create table app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_by uuid references users on delete set null,
  updated_at timestamptz not null default now()
);
insert into app_settings (key, value) values
  ('currency', '"USD"'),
  ('registration_mode', '"invite_only"');

create table app_secrets (
  name        text primary key,
  envelope    bytea not null,
  aad_context text not null,
  updated_by  uuid references users on delete set null,
  updated_at  timestamptz not null default now()
);

-- pricekin_app: INSERT + SELECT only (grants at the bottom); mirrored to stdout as JSON lines.
create table audit_log (
  id        bigserial primary key,
  at        timestamptz not null default now(),
  actor_id  uuid references users on delete set null,
  ip_prefix text,
  action    text not null,
  target    text,
  meta      jsonb not null default '{}'
);
create index audit_log_at_idx on audit_log (at desc, id desc);
create index audit_log_actor_idx on audit_log (actor_id, at desc);

create table ai_usage (
  user_id uuid not null references users on delete cascade,
  day     date not null,
  calls   int not null default 0 check (calls >= 0),
  primary key (user_id, day)
);

create table jobs (
  id         bigserial primary key,
  kind       text not null,
  payload    jsonb not null default '{}',
  run_at     timestamptz not null default now(),  -- 'infinity' = dead (gave up; last_error kept)
  attempts   int not null default 0,
  locked_at  timestamptz,
  last_error text
);
create index jobs_ready_idx on jobs (run_at, id) where locked_at is null;
create index jobs_locked_idx on jobs (locked_at) where locked_at is not null;

-- ───────────── catalog ─────────────

create table product_images (
  id           uuid primary key default gen_random_uuid(),
  bytes        bytea not null check (octet_length(bytes) <= 2097152),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/avif')),
  width        int not null check (width between 1 and 4096),
  height       int not null check (height between 1 and 4096),
  sha256       bytea not null unique check (octet_length(sha256) = 32),
  created_at   timestamptz not null default now()
);

create table products (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(title) <= 300),
  brand      text,
  category   text,
  gtin       text check (gtin ~ '^[0-9]{8,14}$'),
  model      text,
  unit_qty   numeric check (unit_qty > 0),
  unit_kind  text check (unit_kind in ('count', 'g', 'kg', 'ml', 'l', 'oz', 'floz', 'lb', 'gb', 'tb', 'in', 'ft', 'm')),
  image_id   uuid references product_images on delete set null,
  created_at timestamptz not null default now(),
  -- v0.4 search: full-text over title/brand/model/category (websearch_to_tsquery) + pg_trgm on title.
  search     tsvector generated always as (to_tsvector('english',
               coalesce(title, '') || ' ' || coalesce(brand, '') || ' ' || coalesce(model, '') || ' ' || coalesce(category, ''))) stored
);
create unique index products_gtin_uq on products (gtin) where gtin is not null;
create index products_title_trgm_idx on products using gin (title gin_trgm_ops);
create index products_search_idx on products using gin (search);

create table listings (
  id                uuid primary key default gen_random_uuid(),
  product_id        uuid not null references products on delete cascade,
  retailer          text not null check (retailer = lower(retailer)),  -- registrable domain (v0.3)
  url               text not null check (url ~ '^https?://'),
  external_id       text,
  had_affiliate_tag boolean not null default false,
  status            text not null default 'ok' check (status in ('ok', 'blocked', 'gone', 'error')),
  fail_count        int not null default 0 check (fail_count >= 0),
  last_checked_at   timestamptz,
  next_check_at     timestamptz not null default now(),
  created_by        uuid references users on delete set null,
  created_at        timestamptz not null default now(),
  unique (retailer, url)
);
create unique index listings_external_uq on listings (retailer, external_id) where external_id is not null;
create index listings_product_idx on listings (product_id);
create index listings_due_idx on listings (next_check_at) where status in ('ok', 'error');

create table listing_trackers (
  listing_id uuid not null references listings on delete cascade,
  user_id    uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (listing_id, user_id)
);
create index listing_trackers_user_idx on listing_trackers (user_id, created_at);

create table price_points (
  listing_id       uuid not null references listings on delete cascade,
  observed_at      timestamptz not null,
  price_cents      int not null check (price_cents >= 0),
  in_stock         boolean not null,
  list_price_cents int check (list_price_cents >= 0),
  primary key (listing_id, observed_at)
);

-- ───────────── wishlist ─────────────

create table watches (
  user_id            uuid not null references users on delete cascade,
  product_id         uuid not null references products on delete cascade,
  target_price_cents int check (target_price_cents >= 0),
  last_alert_at      timestamptz,
  last_alert_cents   int,
  armed              boolean not null default true,  -- hysteresis: re-arms once price is back above target
  created_at         timestamptz not null default now(),
  primary key (user_id, product_id)
);
-- Implicit grabber watches are not stored here: wishlist derives them from grabs at alert time.
create index watches_product_idx on watches (product_id);

create table groups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 100),
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now()
);

create table group_members (
  group_id  uuid not null references groups on delete cascade,
  user_id   uuid not null references users on delete cascade,
  role      text not null default 'member' check (role in ('admin', 'member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_members_user_idx on group_members (user_id);

-- After groups: group invites reference them.
create table invites (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  kind       text not null check (kind in ('account', 'group')),
  group_id   uuid references groups on delete cascade,
  created_by uuid not null references users on delete cascade,
  email      citext,
  max_uses   int not null default 1 check (max_uses between 1 and 25),
  uses       int not null default 0 check (uses between 0 and max_uses),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  check (expires_at <= created_at + interval '14 days'),
  check ((kind = 'group') = (group_id is not null))
);
create index invites_created_by_idx on invites (created_by);
create index invites_group_idx on invites (group_id) where group_id is not null;

alter table users add constraint users_invited_via_fk
  foreign key (invited_via) references invites (token_hash) on delete set null;

create table occasions (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references users on delete cascade,
  name       text not null check (char_length(name) between 1 and 100),
  on_date    date not null,
  recurs     text check (recurs in ('yearly')),
  created_at timestamptz not null default now()
);
create index occasions_owner_idx on occasions (owner_id, on_date);
create index occasions_date_idx on occasions (on_date);

-- Soft delete only (status), and no updated_at a grab could touch (A3).
-- owner_id is restrict: account deletion must not depend on grab state (cascade would hit grabs' restrict).
create table items (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references users on delete restrict,
  product_id   uuid references products on delete set null,
  title        text not null check (char_length(title) between 1 and 300),
  url          text check (url ~ '^https?://'),
  notes        text not null default '' check (char_length(notes) <= 2000),
  priority     smallint not null default 0 check (priority between 0 and 5),
  occasion_id  uuid references occasions on delete set null,
  mode         text not null check (mode in ('solo', 'group')),
  target_cents int check (target_cents is null or (target_cents >= 0 and mode = 'group')),
  status       text not null default 'active' check (status in ('active', 'past', 'removed')),
  created_at   timestamptz not null default now(),
  past_at      timestamptz,
  check (status <> 'past' or past_at is not null),
  unique (id, mode)  -- target of grabs (item_id, mode) FK
);
create index items_owner_idx on items (owner_id, created_at, id);
create index items_occasion_idx on items (occasion_id) where status = 'active';
create index items_product_idx on items (product_id) where product_id is not null;

create function items_mode_immutable() returns trigger language plpgsql as $$
begin
  if new.mode <> old.mode then
    raise exception 'items.mode is immutable';
  end if;
  return new;
end
$$;
create trigger items_mode_immutable before update of mode on items
  for each row execute function items_mode_immutable();

create table item_groups (
  item_id  uuid not null references items on delete cascade,
  group_id uuid not null references groups on delete cascade,
  primary key (item_id, group_id)
);
create index item_groups_group_idx on item_groups (group_id);

-- Solo items allow at most one grab, enforced by grabs_solo_one: a concurrent second solo grab
-- gets a unique violation, which wishlist maps to 409 `conflict`. `mode` is copied from the item
-- and pinned to it by the composite FK.
create table grabs (
  id           uuid primary key default gen_random_uuid(),
  item_id      uuid not null,
  mode         text not null,
  user_id      uuid not null references users on delete cascade,
  state        text not null default 'reserved' check (state in ('reserved', 'bought')),
  amount_cents int check (amount_cents >= 0),
  note         text not null default '' check (char_length(note) <= 2000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (item_id, user_id),
  foreign key (item_id, mode) references items (id, mode) on delete restrict
);
create unique index grabs_solo_one on grabs (item_id) where mode = 'solo';
create index grabs_user_idx on grabs (user_id, created_at);

create table reveal_requests (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references items on delete restrict,
  created_at timestamptz not null default now()
);
create index reveal_requests_item_idx on reveal_requests (item_id, created_at desc);

-- No FK to grabs: an answer survives an un-grab.
create table reveal_answers (
  request_id            uuid not null references reveal_requests on delete cascade,
  user_id               uuid not null references users on delete cascade,
  answer                text not null check (answer in ('accepted', 'declined', 'withdrawn')),
  display_name_snapshot text check (char_length(display_name_snapshot) <= 80),
  answered_at           timestamptz not null default now(),
  primary key (request_id, user_id),
  check (answer = 'accepted' or display_name_snapshot is null)
);
create index reveal_answers_user_idx on reveal_answers (user_id);

create table notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users on delete cascade,
  kind       text not null check (kind in ('price_drop', 'item_removed', 'item_unshared', 'reveal_requested',
                                           'reveal_answered', 'occasion_past', 'member_joined', 'approval_needed')),
  payload    jsonb not null default '{}',
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index notifications_user_idx on notifications (user_id, created_at desc, id desc);
create index notifications_unread_idx on notifications (user_id) where read_at is null;

create table push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users on delete cascade,
  endpoint   text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 2048),
  keys       jsonb not null,
  created_at timestamptz not null default now()
);
create index push_subscriptions_user_idx on push_subscriptions (user_id);

-- H11: append-only for the app role.
revoke update, delete, truncate on audit_log from pricekin_app;
