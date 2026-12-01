-- v0.18: 'unsupported' = a page Pricekin never fetches (Amazon product pages) or whose own body stayed over
-- MAX_HTML_BYTES for repeated checks. No schedule (next_check_at = infinity) until someone presses "Check again".
alter table listings drop constraint listings_status_check;
alter table listings add constraint listings_status_check check (status in ('ok', 'blocked', 'gone', 'error', 'unsupported'));

-- Too-large product-page failures, counted apart from fail_count (which also drives `blocked`), reset on success.
alter table listings add column too_large_count int not null default 0 check (too_large_count >= 0);

-- Existing Amazon product listings (same shapes as the app's amazonAsin): ASIN backfilled as external_id so a
-- same-ASIN paste joins them (one listing per retailer + ASIN keeps it, per listings_external_uq), then they stop retrying.
with amz as (
  select id, retailer, upper(substring(url from '/(?:dp|gp/product|gp/aw/d)/([A-Za-z0-9]{10})(?:[/?#]|$)')) as asin
    from listings
   where retailer ~ '^(amazon\.[a-z.]{2,6}|amzn\.com)$'
), pick as (
  select distinct on (retailer, asin) id, asin from amz a
   where asin is not null
     and not exists (select 1 from listings x where x.retailer = a.retailer and x.external_id = a.asin)
   order by retailer, asin, id
)
update listings l set external_id = p.asin from pick p where l.id = p.id and l.external_id is null;

update listings set status = 'unsupported', next_check_at = 'infinity'
 where status in ('ok', 'error')
   and retailer ~ '^(amazon\.[a-z.]{2,6}|amzn\.com)$'
   and url ~ '/(dp|gp/product|gp/aw/d)/[A-Za-z0-9]{10}([/?#]|$)';
