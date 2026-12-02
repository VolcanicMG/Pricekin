-- v0.23 store comparison: product identity hints read from the product's own pages, filled only while empty.
-- `brand` already exists (001). `gtin` (001) stays the trusted, unique merge key (v0.6: admin-allowlisted retailers
-- only); a GTIN any page claims goes in `page_gtin` instead: not unique, never used to merge products, only to search
-- for and match the same product at other stores. Both hold digits with a valid GS1 check digit (checked in the app).
alter table products
  add column page_gtin text check (page_gtin ~ '^([0-9]{8}|[0-9]{12,14})$'),
  add column mpn       text check (char_length(mpn) between 1 and 120);
