import { cleanText } from '../clean';
import type { Adapter } from './types';
import type { PoliteFetch } from '../politeFetch';
import { imageUrl, MAX_CENTS, parseJson, pickGtin, readText, toCents } from './util';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === 'object' && v !== null && !Array.isArray(v);
const HANDLE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/([^/?#]+)\/?$/i;

const CART_TTL_MS = 24 * 3600_000;
const CART_CAP = 5000;
const cartCurrency = new Map<string, { cur: string | null; expires: number }>();

/** Clears the per-origin currency cache (tests). */
export const resetShopifyCurrency = (): void => cartCurrency.clear();

/**
 * A storefront's currency from `/cart.js` (the product `.js` carries none), cached per origin for 24 h.
 * Goes through the polite fetch (robots, host spacing); any failure means "unknown" and prices are accepted.
 */
async function storeCurrency(origin: string, f: PoliteFetch, signal: AbortSignal): Promise<string | null> {
  const hit = cartCurrency.get(origin);
  if (hit && hit.expires > Date.now()) return hit.cur;
  let cur: string | null = null;
  try {
    const j = parseJson(await readText(await f(`${origin}/cart.js`, { signal, maxBytes: 64 * 1024 }), 64 * 1024));
    if (isObj(j) && typeof j.currency === 'string' && /^[A-Za-z]{3}$/.test(j.currency)) cur = j.currency.toUpperCase();
  } catch {
    if (signal.aborted) throw signal.reason;
  }
  if (cartCurrency.size >= CART_CAP) cartCurrency.delete(cartCurrency.keys().next().value!);
  cartCurrency.set(origin, { cur, expires: Date.now() + CART_TTL_MS });
  return cur;
}

/** `.js` prices are integer cents; a string is a decimal amount (older/odd themes). */
const cents = (v: unknown): number | null => (typeof v === 'number' ? (Number.isSafeInteger(v) && v > 0 && v <= MAX_CENTS ? v : null) : toCents(v));

/** Shopify storefronts via `/products/<handle>.js` (integer-cents prices, per-variant `available`); picks `?variant=` or the first variant. */
export const shopify: Adapter = {
  name: 'shopify',
  enabled: async () => true,
  matches: (u) => HANDLE.test(u.pathname),
  async extract(u, f, signal, currency) {
    const handle = HANDLE.exec(u.pathname)![1]!.replace(/\.(json|js)$/i, '');
    const js = new URL(`${u.origin}/products/${handle}.js`);
    const res = await f(js.href, { signal });
    const data = parseJson(await readText(res, 1024 * 1024));
    const p = isObj(data) ? data : null;
    const variants = p && Array.isArray(p.variants) ? p.variants.filter(isObj) : [];
    if (!p || !variants.length) throw new Error('not a Shopify product');
    const want = u.searchParams.get('variant');
    const v = variants.find((x) => String(x.id) === want) ?? variants[0]!;
    // product .js has no currency: ask /cart.js; unknown (fetch failed or disallowed) is accepted
    const cur = await storeCurrency(u.origin, f, signal);
    if (cur && cur !== currency.toUpperCase()) throw new Error('Shopify product has no usable price in the instance currency');
    const price = cents(v.price);
    const title = cleanText(p.title, 300);
    if (price === null || !title) throw new Error('Shopify product missing title/price');
    const compare = cents(v.compare_at_price);
    const avail = typeof v.available === 'boolean' ? v.available : typeof v.inventory_quantity === 'number' ? v.inventory_quantity > 0 : true;
    // the product page, not the `.js` endpoint: same final host/path minus `.js`, its query kept (R1 check), plus our variant
    const page = new URL(res.url || js.href);
    page.pathname = page.pathname.replace(/\.js$/i, '');
    if (want) page.searchParams.set('variant', want);
    const first = Array.isArray(p.images) ? p.images[0] : null;
    const img = p.featured_image ?? (isObj(first) ? first.src : first);
    return {
      title,
      brand: cleanText(p.vendor, 120),
      category: cleanText(p.type ?? p.product_type, 120),
      gtin: pickGtin(v.barcode),
      model: null,
      externalId: `${String(p.id)}:${String(v.id)}`.slice(0, 120),
      priceCents: price,
      listPriceCents: compare !== null && compare > price ? compare : null,
      inStock: avail,
      imageUrl: imageUrl(img, u),
      unitQty: null,
      unitKind: null,
      finalUrl: page.href,
    };
  },
};
