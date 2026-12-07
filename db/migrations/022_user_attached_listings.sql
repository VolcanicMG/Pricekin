-- v0.30 "Add another store": a listing a user attached to a product by their own say-so (no GTIN/model evidence).
-- A7 never publishes these after 30 days: only their creator and trackers see them (src/lib/deals/visibility.ts).
alter table listings add column user_attached boolean not null default false;
