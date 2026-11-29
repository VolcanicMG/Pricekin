import { query, type Db } from '@/lib/db';
import { cleanText } from './clean';
import type { Extracted } from './adapters/types';

const UNIT_KINDS = new Set(['count', 'g', 'kg', 'ml', 'l', 'oz', 'floz', 'lb', 'gb', 'tb', 'in', 'ft', 'm']);

/** Normalizes extracted fields to what the products table accepts. */
function fields(ex: Extracted) {
  return {
    title: cleanText(ex.title, 300) ?? 'Untitled product',
    brand: cleanText(ex.brand, 120),
    category: cleanText(ex.category, 120),
    gtin: ex.gtin && /^[0-9]{8,14}$/.test(ex.gtin) ? ex.gtin : null,
    model: cleanText(ex.model, 120),
    unitQty: ex.unitQty && ex.unitQty > 0 && ex.unitKind && UNIT_KINDS.has(ex.unitKind) ? ex.unitQty : null,
    unitKind: ex.unitQty && ex.unitQty > 0 && ex.unitKind && UNIT_KINDS.has(ex.unitKind) ? ex.unitKind : null,
  };
}

/**
 * Product matching: GTIN, then (retailer, external_id), no fuzzy merge.
 * @returns The existing product id, or null.
 */
export async function findProduct(db: Db, retailer: string, ex: Extracted): Promise<string | null> {
  const f = fields(ex);
  if (f.gtin) {
    const [p] = await query<{ id: string }>('select id from products where gtin = $1', [f.gtin], db);
    if (p) return p.id;
  }
  if (ex.externalId) {
    const [l] = await query<{ product_id: string }>('select product_id from listings where retailer = $1 and external_id = $2', [retailer, ex.externalId], db);
    if (l) return l.product_id;
  }
  return null;
}

/** Matches or creates the product for an extraction. */
export async function findOrCreateProduct(db: Db, retailer: string, ex: Extracted): Promise<string> {
  const existing = await findProduct(db, retailer, ex);
  if (existing) return existing;
  const f = fields(ex);
  const [p] = await query<{ id: string }>(
    `insert into products (title, brand, category, gtin, model, unit_qty, unit_kind)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (gtin) where gtin is not null do nothing returning id`,
    [f.title, f.brand, f.category, f.gtin, f.model, f.unitQty, f.unitKind],
    db,
  );
  if (p) return p.id;
  // lost a GTIN race
  return (await findProduct(db, retailer, ex))!;
}

/** Placeholder product for a listing whose first fetch failed: title from the URL path. */
export async function createPlaceholderProduct(db: Db, url: string): Promise<string> {
  const u = new URL(url);
  const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).filter((s) => !/^\d+$/.test(s)).pop() ?? '').replace(/[-_+.]+/g, ' ');
  const title = cleanText(seg, 300) ?? u.hostname;
  const [p] = await query<{ id: string }>('insert into products (title) values ($1) returning id', [title], db);
  return p!.id;
}

/**
 * First successful extraction for a listing that was tracked via placeholder: re-points it to a
 * matching product (moving watches/items, deleting the orphaned placeholder) or enriches the
 * placeholder in place. Must run inside a transaction.
 * @returns The product id the listing now belongs to.
 */
export async function attachProduct(db: Db, listingId: string, currentProductId: string, retailer: string, ex: Extracted): Promise<string> {
  const f = fields(ex);
  if (ex.externalId) {
    await query(
      `update listings set external_id = $2 where id = $1 and external_id is null
         and not exists (select 1 from listings where retailer = $3 and external_id = $2)`,
      [listingId, ex.externalId, retailer],
      db,
    );
  }
  const match = await findProduct(db, retailer, ex);
  if (match && match !== currentProductId) {
    await query('update listings set product_id = $2 where id = $1', [listingId, match], db);
    await query(
      `update watches set product_id = $2 where product_id = $1
         and not exists (select 1 from watches w where w.user_id = watches.user_id and w.product_id = $2)`,
      [currentProductId, match],
      db,
    );
    await query('update items set product_id = $2 where product_id = $1', [currentProductId, match], db);
    await query('delete from products where id = $1 and not exists (select 1 from listings where product_id = $1)', [currentProductId], db);
    return match;
  }
  await query(
    `update products set title = $2, brand = $3, category = $4, model = $5, unit_qty = $6, unit_kind = $7,
            gtin = case when $8::text is not null and not exists (select 1 from products where gtin = $8 and id <> $1) then $8 else gtin end
      where id = $1`,
    [currentProductId, f.title, f.brand, f.category, f.model, f.unitQty, f.unitKind, f.gtin],
    db,
  );
  return currentProductId;
}

/** Queues a `catalog.image` download when the product has no image yet. */
export async function enqueueImage(db: Db, productId: string, imageUrl: string | null): Promise<void> {
  if (!imageUrl || !/^https?:\/\//.test(imageUrl)) return;
  await query(
    `insert into jobs (kind, payload)
     select 'catalog.image', jsonb_build_object('productId', $1::uuid::text, 'url', $2::text)
      where exists (select 1 from products where id = $1::uuid and image_id is null)
        and not exists (select 1 from jobs where kind = 'catalog.image' and payload->>'productId' = $1::uuid::text)`,
    [productId, imageUrl],
    db,
  );
}
