import { cleanText } from '../clean';
import type { Adapter, Extracted } from './types';
import { imageUrl, pickGtin, readText, toCents } from './util';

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

/** Flattens ld+json blocks (arrays, @graph) into candidate nodes. */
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
      if (Array.isArray(n)) stack.push(...n);
      else if (isObj(n)) {
        out.push(n);
        if (n['@graph']) stack.push(n['@graph']);
      }
    }
  }
  return out;
}

const IN_STOCK = /(InStock|LimitedAvailability|OnlineOnly|InStoreOnly)$/;

/** Picks the lowest-priced offer of a Product node. */
function bestOffer(p: J, currency: string): { price: number; list: number | null; inStock: boolean } | null {
  const offers: J[] = [];
  for (const o of arr(p.offers)) if (isObj(o)) offers.push(o, ...arr(o.offers).filter(isObj));
  let best: { price: number; list: number | null; inStock: boolean } | null = null;
  for (const o of offers) {
    const spec = arr(o.priceSpecification).filter(isObj);
    // missing currency is accepted (most pages omit it); a different one is not a price we can store
    const cur = [o.priceCurrency, ...spec.map((x) => x.priceCurrency)].find((c) => typeof c === 'string');
    if (typeof cur === 'string' && cur.trim().toUpperCase() !== currency) continue;
    const price = toCents(o.price ?? o.lowPrice ?? spec.find((s) => !/list|strike/i.test(String(s.priceType ?? '')))?.price);
    if (price === null) continue;
    const listSpec = toCents(spec.find((s) => /list|strike/i.test(String(s.priceType ?? '')))?.price);
    const list = listSpec !== null && listSpec > price ? listSpec : null;
    const inStock = o.availability === undefined ? true : IN_STOCK.test(String(o.availability));
    if (!best || price < best.price) best = { price, list, inStock };
  }
  return best;
}

/** schema.org Product/Offer JSON-LD from any page. */
export const jsonld: Adapter = {
  name: 'jsonld',
  enabled: async () => true,
  matches: () => true,
  async extract(u, f, signal, currency) {
    const html = await readText(await f(u.href, { signal }));
    const p = nodes(html).find((n) => typeOf(n).includes('Product'));
    if (!p) throw new Error('no schema.org Product found');
    const offer = bestOffer(p, currency);
    const title = cleanText(p.name, 300);
    if (!offer || !title) throw new Error('Product has no usable name/price');
    const brand = isObj(p.brand) ? p.brand.name : p.brand;
    const category = Array.isArray(p.category) ? p.category[0] : p.category;
    const img = Array.isArray(p.image) ? p.image[0] : p.image;
    const ex: Extracted = {
      title,
      brand: cleanText(brand, 120),
      category: cleanText(isObj(category) ? category.name : category, 120),
      gtin: pickGtin(p.gtin13, p.gtin12, p.gtin14, p.gtin8, p.gtin, p.gtin),
      model: cleanText(p.model && isObj(p.model) ? p.model.name : (p.model ?? p.mpn), 120),
      externalId: cleanText(p.sku ?? p.productID, 120),
      priceCents: offer.price,
      listPriceCents: offer.list,
      inStock: offer.inStock,
      imageUrl: imageUrl(isObj(img) ? img.url : img, u),
      unitQty: null,
      unitKind: null,
    };
    return ex;
  },
};
