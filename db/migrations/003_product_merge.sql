-- Catalog async tracking: a placeholder product can later merge into an existing one (trusted GTIN, v0.6).
-- Products are never deleted on merge, so wishlist items/watches keep their product_id; reads follow merged_into one hop.
alter table products add column merged_into uuid null references products on delete set null;
alter table products add constraint products_not_self_merged check (merged_into is null or merged_into <> id);
create index products_merged_into_idx on products (merged_into) where merged_into is not null;
