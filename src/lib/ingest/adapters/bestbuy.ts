import { getSecret } from '@/lib/crypto/secrets';
import { cleanText } from '../clean';
import { BlockedError, GoneError } from '../errors';
import type { Adapter } from './types';
import { assertDirect, imageUrl, parseJson, pickGtin, readText, toCents } from './util';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Missing key (or any secret-store failure) disables the adapter. */
async function apiKey(): Promise<string | null> {
  try {
    return (await getSecret('bestbuy_api_key')) || null;
  } catch {
    return null;
  }
}

/** Best Buy official Products API by SKU. The key only ever travels in the request URL to api.bestbuy.com and is never logged. */
export const bestbuy: Adapter = {
  name: 'bestbuy',
  enabled: async () => (await apiKey()) !== null,
  matches: (u) => /(^|\.)bestbuy\.com$/i.test(u.hostname) && skuOf(u) !== null,
  async extract(u, f, signal) {
    const sku = skuOf(u);
    const key = await apiKey();
    if (!sku || !key) throw new Error('bestbuy: no sku or key');
    const show = 'sku,name,manufacturer,regularPrice,salePrice,onlineAvailability,upc,modelNumber,image,categoryPath.name';
    const api = `https://api.bestbuy.com/v1/products/${sku}.json?show=${show}&apiKey=${encodeURIComponent(key)}`;
    let p: unknown;
    try {
      const res = await f(api, { signal, redirect: 'error' });
      assertDirect(res, 'api.bestbuy.com');
      p = parseJson(await readText(res, 1024 * 1024));
    } catch (err) {
      // the URL carries the key: never let the original message escape (C2-4)
      if (signal.aborted) throw err;
      if (err instanceof BlockedError) throw new BlockedError('bestbuy: blocked');
      if (err instanceof GoneError) throw new GoneError('bestbuy: gone');
      throw new Error('bestbuy: request failed');
    }
    if (!isObj(p)) throw new Error('bestbuy: bad response');
    const sale = toCents(p.salePrice);
    const regular = toCents(p.regularPrice);
    const price = sale ?? regular;
    const title = cleanText(p.name, 300);
    if (price === null || !title) throw new Error('bestbuy: missing name/price');
    const cats = Array.isArray(p.categoryPath) ? p.categoryPath.filter(isObj) : [];
    return {
      source: 'bestbuy',
      title,
      brand: cleanText(p.manufacturer, 120),
      category: cleanText(cats[cats.length - 1]?.name, 120),
      gtin: pickGtin(p.upc),
      model: cleanText(p.modelNumber, 120),
      externalId: String(sku),
      priceCents: price,
      listPriceCents: regular !== null && regular > price ? regular : null,
      inStock: p.onlineAvailability === true,
      imageUrl: imageUrl(p.image, u),
      unitQty: null,
      unitKind: null,
    };
  },
};

/** SKU from `?skuId=` or a `<sku>.p` path segment. */
function skuOf(u: URL): string | null {
  const q = u.searchParams.get('skuId');
  if (q && /^\d{4,10}$/.test(q)) return q;
  return /\/(\d{4,10})\.p\/?$/.exec(u.pathname)?.[1] ?? null;
}
