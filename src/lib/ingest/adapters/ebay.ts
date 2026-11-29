import { getSecret } from '@/lib/crypto/secrets';
import { cleanText } from '../clean';
import { GoneError } from '../errors';
import type { PoliteFetch } from '../politeFetch';
import type { Adapter } from './types';
import { assertDirect, imageUrl, parseJson, pickGtin, readText, toCents } from './util';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === 'object' && v !== null && !Array.isArray(v);

async function creds(): Promise<{ id: string; secret: string } | null> {
  try {
    const [id, secret] = await Promise.all([getSecret('ebay_client_id'), getSecret('ebay_client_secret')]);
    return id && secret ? { id, secret } : null;
  } catch {
    return null;
  }
}

let token: { value: string; expires: number } | null = null;

/** Application OAuth token (client credentials), cached until shortly before expiry. */
async function appToken(f: PoliteFetch, signal: AbortSignal): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  const c = await creds();
  if (!c) throw new Error('ebay: not configured');
  const res = await f('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString('base64')}`,
    },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
    maxBytes: 64 * 1024,
  });
  assertDirect(res, 'api.ebay.com');
  const j = parseJson(await readText(res, 64 * 1024));
  if (!isObj(j) || typeof j.access_token !== 'string') throw new Error('ebay: token response malformed');
  token = { value: j.access_token, expires: Date.now() + (typeof j.expires_in === 'number' ? j.expires_in : 3600) * 1000 };
  return token.value;
}

/** Drops the cached token (tests). */
export const resetEbayToken = (): void => {
  token = null;
};

/** eBay Browse API (legacy item id from `/itm/<id>`), NEW condition + FIXED_PRICE only; plain item URLs, no Partner Network. */
export const ebay: Adapter = {
  name: 'ebay',
  enabled: async () => (await creds()) !== null,
  matches: (u) => /(^|\.)ebay\.com$/i.test(u.hostname) && itemId(u) !== null,
  async extract(u, f, signal) {
    const id = itemId(u);
    if (!id) throw new GoneError('ebay: no item id');
    const t = await appToken(f, signal);
    const res = await f(`https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=${id}`, {
      signal,
      redirect: 'error',
      headers: { authorization: `Bearer ${t}`, 'x-ebay-c-marketplace-id': 'EBAY_US' },
      maxBytes: 1024 * 1024,
    });
    assertDirect(res, 'api.ebay.com');
    const p = parseJson(await readText(res, 1024 * 1024));
    if (!isObj(p)) throw new Error('ebay: bad response');
    const opts = Array.isArray(p.buyingOptions) ? p.buyingOptions : [];
    if (String(p.condition ?? '').toLowerCase() !== 'new' || !opts.includes('FIXED_PRICE')) throw new GoneError('ebay: only new fixed-price listings are supported');
    if (typeof p.itemEndDate === 'string' && Date.parse(p.itemEndDate) < Date.now()) throw new GoneError('ebay: listing ended');
    const price = isObj(p.price) ? toCents(p.price.value) : null;
    const title = cleanText(p.title, 300);
    if (price === null || !title) throw new Error('ebay: missing title/price');
    const mk = isObj(p.marketingPrice) && isObj(p.marketingPrice.originalPrice) ? toCents(p.marketingPrice.originalPrice.value) : null;
    const avail = Array.isArray(p.estimatedAvailabilities) ? p.estimatedAvailabilities.filter(isObj)[0] : undefined;
    return {
      source: 'ebay',
      title,
      brand: cleanText(p.brand, 120),
      category: cleanText(typeof p.categoryPath === 'string' ? p.categoryPath.split('|').pop() : null, 120),
      gtin: pickGtin(p.gtin),
      model: cleanText(p.mpn, 120),
      externalId: id,
      priceCents: price,
      listPriceCents: mk !== null && mk > price ? mk : null,
      inStock: avail ? avail.estimatedAvailabilityStatus === 'IN_STOCK' : true,
      imageUrl: imageUrl(isObj(p.image) ? p.image.imageUrl : null, u),
      unitQty: null,
      unitKind: null,
    };
  },
};

function itemId(u: URL): string | null {
  return /\/itm\/(?:[^/]+\/)?(\d{9,14})(?:[/?]|$)/.exec(u.pathname + u.search)?.[1] ?? null;
}
