-- v0.22: Amazon /dp/<ASIN> product pages on the read stores are checked like any other page (12 h cadence, set by the
-- worker). Listings 012 parked as 'unsupported' go back to normal checking, due now. Other Amazon pages stay parked.
update listings
   set status = 'ok', fail_count = 0, too_large_count = 0, fail_reason = null, next_check_at = now()
 where status = 'unsupported'
   and retailer in ('amazon.com', 'amazon.ca', 'amazon.co.uk', 'amazon.com.au', 'amazon.de', 'amazon.fr', 'amazon.it', 'amazon.es')
   and url ~ '/(dp|gp/product|gp/aw/d)/[A-Za-z0-9]{10}([/?#]|$)';
