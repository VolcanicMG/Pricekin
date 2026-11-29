import { cleanText } from '../clean';
import type { Adapter } from './types';
import { imageUrl, parseJson, pickGtin, readText, toCents } from './util';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === 'object' && v !== null && !Array.isArray(v);
const HANDLE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/([^/?#]+)\/?$/i;

/** Shopify storefronts via `/products/<handle>.json` (picks `?variant=` or the first variant). */
export const shopify: Adapter = {
  name: 'shopify',
  enabled: async () => true,
  matches: (u) => HANDLE.test(u.pathname),
  async extract(u, f, signal) {
    const handle = HANDLE.exec(u.pathname)![1]!.replace(/\.json$/i, '');
    const json = new URL(`${u.origin}/products/${handle}.json`);
    const data = parseJson(await readText(await f(json.href, { signal }), 1024 * 1024));
    const p = isObj(data) && isObj(data.product) ? data.product : null;
    const variants = p && Array.isArray(p.variants) ? p.variants.filter(isObj) : [];
    if (!p || !variants.length) throw new Error('not a Shopify product');
    const want = u.searchParams.get('variant');
    const v = variants.find((x) => String(x.id) === want) ?? variants[0]!;
    const price = toCents(v.price);
    const title = cleanText(p.title, 300);
    if (price === null || !title) throw new Error('Shopify product missing title/price');
    const compare = toCents(v.compare_at_price);
    const avail = typeof v.available === 'boolean' ? v.available : typeof v.inventory_quantity === 'number' ? v.inventory_quantity > 0 : true;
    const img = isObj(p.image) ? p.image.src : Array.isArray(p.images) && isObj(p.images[0]) ? p.images[0].src : null;
    return {
      source: 'shopify',
      title,
      brand: cleanText(p.vendor, 120),
      category: cleanText(p.product_type, 120),
      gtin: pickGtin(v.barcode),
      model: null,
      externalId: `${String(p.id)}:${String(v.id)}`.slice(0, 120),
      priceCents: price,
      listPriceCents: compare !== null && compare > price ? compare : null,
      inStock: avail,
      imageUrl: imageUrl(img, u),
      unitQty: null,
      unitKind: null,
    };
  },
};
