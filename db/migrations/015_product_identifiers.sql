-- v0.23 store comparison.
-- products.mpn: identity hint, filled only while empty and only from a placeholder's own first page or an
-- admin-trusted retailer's page (`brand` already exists, same rule). `products.gtin` stays the v0.6 trusted, unique
-- merge key.
-- listings.page_gtin: the GTIN this listing's own page last gave (GS1 check digit checked in the app). Listing-scoped:
-- read only through listings the reader may see, never a merge key.
-- listings.origin: 'attach' = added to an existing product by "Add this store". Such a listing stays private to its
-- creator and trackers (no 30-day publication, no grabber alerts) unless its retailer is trusted or its page GTIN
-- equals the product's trusted gtin (visibility.ts `publishedListing`).
alter table products
  add column mpn text check (char_length(mpn) between 1 and 120);
alter table listings
  add column page_gtin text check (page_gtin ~ '^([0-9]{8}|[0-9]{12,14})$'),
  add column origin    text not null default 'track' check (origin in ('track', 'attach'));
