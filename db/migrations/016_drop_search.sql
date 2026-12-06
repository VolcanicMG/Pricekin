-- v0.24: search removed. Pricekin tracks pages people add and runs the wishlist; nothing searches for products.
-- Drops everything only the removed features (catalog search, saved searches, SearXNG/Brave search prices, store
-- comparison) used. Nothing was deployed with them, so no data is carried over.

-- saved searches (004, 005, 010)
alter table watches drop column source_search_id;
drop table saved_search_suggestions;
drop table saved_search_hits;
drop table saved_searches;
delete from notifications where kind = 'search_match';
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('price_drop', 'item_removed', 'item_unshared', 'reveal_requested', 'reveal_answered',
                  'occasion_past', 'member_joined', 'approval_needed'));

-- search price fallback (013): snippet prices, their schedule columns, usage and health
delete from price_points where source = 'search';
alter table price_points drop column source;
alter table listings drop column search_checked_at, drop column search_changed_at;
drop table search_usage;
drop table search_health;
delete from app_settings where key in ('search_fallback', 'web_search');
delete from app_secrets where name = 'brave_key';

-- store comparison (015): identity hints and "Add this store" listings
-- Untrusted attached listings were private (A7); without `origin` they'd turn public, so drop them.
delete from listings where origin = 'attach' and not exists (
  select 1 from app_settings ts where ts.key = 'trusted_retailers' and jsonb_typeof(ts.value) = 'array' and ts.value ? retailer);
alter table listings drop column origin, drop column page_gtin;
alter table products drop column mpn;

-- catalog search indexes (001): full-text and trigram over product text
drop index products_search_idx;
drop index products_title_trgm_idx;
alter table products drop column search;

-- queued jobs of the removed worker kinds
delete from jobs where kind in ('catalog.saved_search', 'catalog.search_prices');
