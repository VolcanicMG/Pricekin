-- v0.18: 'unsupported' = a page Pricekin never fetches (Amazon product pages) or one that stayed unreadable
-- (too large / no parseable product) after repeated checks. Terminal like 'blocked': next_check_at = infinity.
alter table listings drop constraint listings_status_check;
alter table listings add constraint listings_status_check check (status in ('ok', 'blocked', 'gone', 'error', 'unsupported'));

-- Existing Amazon product listings stop retrying (they failed on page size); same shape as the app's isAmazonProductUrl.
update listings set status = 'unsupported', next_check_at = 'infinity'
 where status in ('ok', 'error')
   and retailer ~ '^amazon\.[a-z.]{2,6}$'
   and url ~ '/(dp|gp/product)/[A-Za-z0-9]{10}([/?#]|$)';
