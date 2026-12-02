import { query, type Db } from '@/lib/db';
import { cleanText } from './clean';
import type { Extracted } from './adapters/types';

const UNIT_KINDS = new Set(['count', 'g', 'kg', 'ml', 'l', 'oz', 'floz', 'lb', 'gb', 'tb', 'in', 'ft', 'm']);

/**
 * v0.6 GTIN trust: a cross-retailer GTIN is believed only from an admin-allowlisted
 * retailer (`app_settings.trusted_retailers`, jsonb array of registrable domains; missing = []).
 */
export async function gtinTrusted(db: Db, retailer: string): Promise<boolean> {
  const [r] = await query<{ ok: boolean }>(
    "select coalesce(value ? $1, false) as ok from app_settings where key = 'trusted_retailers' and jsonb_typeof(value) = 'array'",
    [retailer],
    db,
  );
  return r?.ok === true;
}

/** Normalizes extracted fields to what the products table accepts; an untrusted GTIN is dropped entirely. */
function fields(ex: Extracted, trusted: boolean) {
  const unit = ex.unitQty && ex.unitQty > 0 && ex.unitKind && UNIT_KINDS.has(ex.unitKind);
  return {
    title: cleanText(ex.title, 300) ?? 'Untitled product',
    brand: cleanText(ex.brand, 120),
    category: cleanText(ex.category, 120),
    gtin: trusted && ex.gtin && /^[0-9]{8,14}$/.test(ex.gtin) ? ex.gtin : null,
    model: cleanText(ex.model, 120),
    unitQty: unit ? ex.unitQty : null,
    unitKind: unit ? ex.unitKind : null,
  };
}

/**
 * Product matching, no fuzzy merge: trusted GTIN first, then same-retailer (retailer, external_id).
 * Follows `merged_into` one hop.
 * @returns The existing product id, or null.
 */
async function findProduct(db: Db, retailer: string, ex: Extracted, trusted: boolean): Promise<string | null> {
  const f = fields(ex, trusted);
  if (f.gtin) {
    const [p] = await query<{ id: string }>('select coalesce(merged_into, id) as id from products where gtin = $1', [f.gtin], db);
    if (p) return p.id;
  }
  if (ex.externalId) {
    const [l] = await query<{ id: string }>(
      `select coalesce(p.merged_into, p.id) as id from listings l join products p on p.id = l.product_id
        where l.retailer = $1 and l.external_id = $2`,
      [retailer, ex.externalId],
      db,
    );
    if (l) return l.id;
  }
  return null;
}

/** Placeholder product for a listing that hasn't been checked yet: title from the URL path. */
export async function createPlaceholderProduct(db: Db, url: string): Promise<string> {
  const u = new URL(url);
  const last = u.pathname.split('/').filter(Boolean).filter((s) => !/^\d+$/.test(s)).pop() ?? '';
  let seg = last;
  try {
    seg = decodeURIComponent(last);
  } catch {
    // malformed escape: keep the raw segment
  }
  const title = cleanText(seg.replace(/[-_+.]+/g, ' '), 300) ?? u.hostname;
  const [p] = await query<{ id: string }>('insert into products (title) values ($1) returning id', [title], db);
  return p!.id;
}

/**
 * First successful extraction for a never-priced placeholder listing (runs inside a transaction).
 * A trusted match P2 absorbs the listing and the placeholder is marked `merged_into = P2` (never
 * deleted, never touching wishlist tables); otherwise the placeholder is enriched in place.
 * Products shared with other listings are left alone.
 * @returns The listing's product id and whether the placeholder was enriched in place (image eligible, C2-5).
 */
export async function attachProduct(db: Db, listingId: string, currentProductId: string, retailer: string, ex: Extracted): Promise<{ id: string; enriched: boolean }> {
  const [{ n }] = await query<{ n: string }>('select count(*) n from listings where product_id = $1', [currentProductId], db) as [{ n: string }];
  if (Number(n) !== 1) return { id: currentProductId, enriched: false };
  if (ex.externalId) {
    await query(
      `update listings set external_id = $2 where id = $1 and external_id is null
         and not exists (select 1 from listings where retailer = $3 and external_id = $2)`,
      [listingId, ex.externalId, retailer],
      db,
    );
  }
  const trusted = await gtinTrusted(db, retailer);
  const match = await findProduct(db, retailer, ex, trusted);
  if (match && match !== currentProductId) {
    await query('update listings set product_id = $2 where product_id = $1', [currentProductId, match], db);
    await query('update products set merged_into = $2 where id = $1', [currentProductId, match], db);
    await query('update products set merged_into = $2 where merged_into = $1', [currentProductId, match], db);
    return { id: match, enriched: false };
  }
  const f = fields(ex, trusted);
  await query(
    `update products set title = $2, brand = $3, category = $4, model = $5, unit_qty = $6, unit_kind = $7,
            gtin = case when $8::text is not null and not exists (select 1 from products where gtin = $8 and id <> $1) then $8 else gtin end
      where id = $1`,
    [currentProductId, f.title, f.brand, f.category, f.model, f.unitQty, f.unitKind, f.gtin],
    db,
  );
  await fillIdentifiers(db, currentProductId, ex);
  return { id: currentProductId, enriched: true };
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

/**
 * v0.23: the product's identity hints (MPN, brand) from a page, each only while still empty; never overwrites, never
 * touches the trusted `gtin` merge key. Callers pass only a placeholder's own first page (`attachProduct`) or an
 * admin-trusted retailer's page: an arbitrary page must not shape a product other people see.
 */
export async function fillIdentifiers(db: Db, productId: string, ex: Pick<Extracted, 'mpn' | 'brand'>): Promise<void> {
  const mpn = cleanText(ex.mpn, 120);
  const brand = cleanText(ex.brand, 120);
  if (!mpn && !brand) return;
  await query(
    `update products set mpn = coalesce(mpn, $2), brand = coalesce(brand, $3)
      where id = $1 and ((mpn is null and $2::text is not null) or (brand is null and $3::text is not null))`,
    [productId, mpn, brand],
    db,
  );
}
