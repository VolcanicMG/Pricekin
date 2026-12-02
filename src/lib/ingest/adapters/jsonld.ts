import { SafeFetchError } from '@/lib/net/safeFetch';
import { cleanText } from '../clean';
import { PageTooLargeError } from '../errors';
import type { Adapter, Extracted } from './types';
import { imageUrl, pickGtin, readText, toCents } from './util';
import { walmartFromNextData } from './walmart';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const typeOf = (n: J): string[] => arr(n['@type']).map(String);

const MAX_BLOCKS = 30;
const MAX_BLOCK_CHARS = 512 * 1024;

/** Case-insensitive indexOf for a lowercase ASCII needle starting with `<`; linear in the haystack. */
function indexOfCI(hay: string, needle: string, from: number): number {
  for (let i = hay.indexOf('<', from); i >= 0; i = hay.indexOf('<', i + 1)) {
    if (hay.slice(i, i + needle.length).toLowerCase() === needle) return i;
  }
  return -1;
}

/** Raw text of up to 30 ld+json script blocks. Linear scan (no backtracking regex over the page). */
export function ldJsonBlocks(html: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (out.length < MAX_BLOCKS) {
    i = indexOfCI(html, '<script', i);
    if (i < 0) break;
    const gt = html.indexOf('>', i);
    if (gt < 0) break;
    const end = indexOfCI(html, '</script', gt + 1);
    if (end < 0) break;
    const attrs = html.slice(i + 7, Math.min(gt, i + 7 + 1024)).toLowerCase();
    if (/(^|\s)type\s*=\s*["']?application\/ld\+json/.test(attrs)) out.push(html.slice(gt + 1, Math.min(end, gt + 1 + MAX_BLOCK_CHARS)));
    i = end + 8;
  }
  return out;
}

/** Flattens ld+json blocks (arrays, @graph) into candidate nodes, in document order. */
function nodes(html: string): J[] {
  const out: J[] = [];
  for (const block of ldJsonBlocks(html)) {
    let data: unknown;
    try {
      data = JSON.parse(block);
    } catch {
      continue;
    }
    const stack = [data];
    while (stack.length) {
      const n = stack.pop();
      if (Array.isArray(n)) for (let i = n.length - 1; i >= 0; i--) stack.push(n[i]);
      else if (isObj(n)) {
        out.push(n);
        if (n['@graph']) stack.push(n['@graph']);
      }
    }
  }
  return out;
}

const IN_STOCK = /(^|[/#])(instock|limitedavailability|onlineonly|instoreonly)$/i;
type Offer = { price: number; list: number | null; inStock: boolean; url: unknown };

/** `availability` may be a string or `{ "@id": … }`; match case-insensitively. Missing = in stock. */
function availableOf(a: unknown): boolean {
  if (a === undefined || a === null) return true;
  const v = typeof a === 'string' ? a : isObj(a) ? a['@id'] : null;
  return typeof v === 'string' && IN_STOCK.test(v.trim());
}

/** The cheapest in-stock offer of a node in the instance currency, else the cheapest overall. */
function bestOffer(p: J, currency: string): Offer | null {
  const offers: J[] = [];
  for (const o of arr(p.offers)) if (isObj(o)) offers.push(o, ...arr(o.offers).filter(isObj));
  const found: Offer[] = [];
  for (const o of offers) {
    const spec = arr(o.priceSpecification).filter(isObj);
    // missing currency is accepted (most pages omit it); a different one is not a price we can store
    const cur = [o.priceCurrency, ...spec.map((x) => x.priceCurrency)].find((c) => typeof c === 'string');
    if (typeof cur === 'string' && cur.trim().toUpperCase() !== currency) continue;
    const price = toCents(o.price ?? o.lowPrice ?? spec.find((s) => !/list|strike/i.test(String(s.priceType ?? '')))?.price);
    if (price === null) continue;
    const listSpec = toCents(spec.find((s) => /list|strike/i.test(String(s.priceType ?? '')))?.price);
    // where the offer says it is sold (its own url, else the seller's): editorial pages point at another store
    const where = o.url ?? (isObj(o.seller) ? o.seller.url : undefined);
    found.push({ price, list: listSpec !== null && listSpec > price ? listSpec : null, inStock: availableOf(o.availability), url: where });
  }
  const cheapest = (l: Offer[]) => l.reduce<Offer | null>((m, o) => (!m || o.price < m.price ? o : m), null);
  return cheapest(found.filter((o) => o.inStock)) ?? cheapest(found);
}

/** Normalizes a URL for page matching (no hash, no trailing slash); null if unparseable. */
function norm(v: unknown, base: URL): string | null {
  if (typeof v !== 'string') return null;
  try {
    const x = new URL(v, base);
    x.hash = '';
    return x.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

// Group fields a variant inherits: only what choose()/extract() read (a spread of every key is O(keys × variants)).
const INHERITED = ['name', 'brand', 'category', 'image', 'gtin13', 'gtin12', 'gtin14', 'gtin8', 'gtin', 'model', 'mpn', 'sku', 'productID'];
// Variant-own fields; offers/url/@id are never inherited (the group's url/@id must not make every variant look like the page).
const OWN = [...INHERITED, 'offers', 'url', '@id'];

/** Copies only the listed keys that are present. */
function only(n: J, keys: string[]): J {
  const out: J = {};
  for (const k of keys) if (n[k] !== undefined) out[k] = n[k];
  return out;
}

/** A ProductGroup's variants (inheriting the group's fields), or the node itself. */
function leaves(p: J): J[] {
  const vs = arr(p.hasVariant).filter(isObj);
  if (!vs.length) return [p];
  const group = only(p, INHERITED);
  return vs.slice(0, 200).map((v) => ({ ...group, ...only(v, OWN) }));
}

/**
 * Picks the product and offer this page is about: the Product whose url/@id is the page URL, else
 * the first (document order) with a usable offer; within a variant group prefer the variant named
 * by `?variant=`/url/sku, else the cheapest in-stock one.
 */
function choose(all: J[], u: URL, currency: string): { node: J; offer: Offer } | null {
  const page = norm(u.href, u);
  const want = u.searchParams.get('variant');
  const products = all.filter((n) => typeOf(n).some((t) => t === 'Product' || t === 'ProductGroup'));
  const pick = (p: J): { node: J; offer: Offer } | null => {
    const cands = leaves(p).map((node) => ({ node, offer: bestOffer(node, currency) })).filter((c): c is { node: J; offer: Offer } => c.offer !== null);
    const named = cands.find((c) => {
      const url = norm(c.node.url, u) ?? norm(c.node['@id'], u);
      return (want && (String(c.node.sku) === want || String(c.node.productID) === want || norm(c.node.url, u)?.endsWith(`variant=${want}`))) || (url !== null && url === page);
    });
    if (named) return named;
    const stocked = cands.filter((c) => c.offer.inStock);
    return (stocked.length ? stocked : cands).reduce<{ node: J; offer: Offer } | null>((m, c) => (!m || c.offer.price < m.offer.price ? c : m), null);
  };
  const matching = products.find((p) => [p.url, p['@id']].some((x) => norm(x, u) === page));
  const m = matching ? pick(matching) : null;
  if (m) return m;
  for (const p of products) {
    const r = pick(p);
    if (r) return r;
  }
  return null;
}

/** schema.org Product/Offer JSON-LD from any page. */
export const jsonld: Adapter = {
  name: 'jsonld',
  enabled: async () => true,
  matches: () => true,
  async extract(u, f, signal, currency) {
    let res: Response;
    try {
      res = await f(u.href, { signal });
    } catch (err) {
      // v0.18: only this page's own body counts as "too large" (politeFetch reports robots.txt's differently)
      if (err instanceof SafeFetchError && err.reason === 'too_large') throw new PageTooLargeError(err.message);
      throw err;
    }
    const html = await readText(res);
    const all = nodes(html);
    // Walmart's JSON-LD carries no Product; its own item is in __NEXT_DATA__ (v0.21), matched to the page we landed on
    if (!all.some((n) => typeOf(n).some((t) => t === 'Product' || t === 'ProductGroup'))) {
      const w = walmartFromNextData(html, new URL(res.url || u.href), currency);
      if (w) return { ...w, finalUrl: res.url || u.href };
    }
    if (!all.some((n) => typeOf(n).some((t) => t === 'Product' || t === 'ProductGroup'))) throw new Error('no schema.org Product found');
    const chosen = choose(all, u, currency);
    const p = chosen?.node;
    const title = cleanText(p?.name, 300);
    if (!chosen || !p || !title) throw new Error('Product has no usable name/price');
    const offer = chosen.offer;
    const brand = Array.isArray(p.brand) ? (isObj(p.brand[0]) ? p.brand[0].name : p.brand[0]) : isObj(p.brand) ? p.brand.name : p.brand;
    const category = Array.isArray(p.category) ? p.category[0] : p.category;
    const img = Array.isArray(p.image) ? p.image[0] : p.image;
    const ex: Extracted = {
      title,
      brand: cleanText(brand, 120),
      category: cleanText(isObj(category) ? category.name : category, 120),
      gtin: pickGtin(p.gtin13, p.gtin12, p.gtin14, p.gtin8, p.gtin),
      model: cleanText(p.model && isObj(p.model) ? p.model.name : (p.model ?? p.mpn), 120),
      mpn: cleanText(typeof p.mpn === 'number' ? String(p.mpn) : p.mpn, 120) ?? undefined,
      externalId: cleanText(p.sku ?? p.productID, 120),
      priceCents: offer.price,
      listPriceCents: offer.list,
      inStock: offer.inStock,
      // ImageObject carries `url` or `contentUrl` (IKEA uses only contentUrl)
      imageUrl: imageUrl(isObj(img) ? (img.url ?? img.contentUrl) : img, u),
      unitQty: null,
      unitKind: null,
      finalUrl: res.url || u.href,
      // same http(s)-resolved-against-the-page rule as images
      offerUrl: imageUrl(offer.url, new URL(res.url || u.href)) ?? undefined,
    };
    return ex;
  },
};
