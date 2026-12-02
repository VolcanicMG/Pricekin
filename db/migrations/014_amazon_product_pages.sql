-- v0.22: Amazon /dp/<ASIN> product pages on the read store of the instance currency are checked like any other page
-- (12 h cadence, set by the worker). Listings 012 parked as 'unsupported' there go back to normal checking, due now.
-- Other Amazon pages (other stores or currencies, non-product paths) stay parked. The product path is matched on the
-- URL's path only (never its query). The currency is app_settings.currency as the app reads it (default USD).
update listings l
   set status = 'ok', fail_count = 0, too_large_count = 0, fail_reason = null, next_check_at = now()
  from (values ('amazon.com', 'USD'), ('amazon.ca', 'CAD'), ('amazon.co.uk', 'GBP'), ('amazon.com.au', 'AUD'),
               ('amazon.de', 'EUR'), ('amazon.fr', 'EUR'), ('amazon.it', 'EUR'), ('amazon.es', 'EUR')) as s (retailer, currency)
 where l.status = 'unsupported'
   and l.retailer = s.retailer
   and s.currency = coalesce((select upper(value #>> '{}') from app_settings
                                where key = 'currency' and jsonb_typeof(value) = 'string' and value #>> '{}' ~ '^[A-Za-z]{3}$'), 'USD')
   and substring(l.url from '^https?://[^/?#]+([^?#]*)') ~ '/(dp|gp/product|gp/aw/d)/[A-Za-z0-9]{10}(/|$)';
