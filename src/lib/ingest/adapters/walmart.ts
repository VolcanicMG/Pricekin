import { cleanText } from '../clean';
import type { Extracted } from './types';
import { imageUrl, pickGtin, toCents } from './util';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === 'object' && v !== null && !Array.isArray(v);
const MAX_NEXT_DATA_CHARS = 2 * 1024 * 1024;

/** Walmart's own item id from a `walmart.com/ip/[slug/]<id>` URL, else null. */
export function walmartItemId(u: URL): string | null {
  if (u.hostname.toLowerCase().replace(/^www\./, '') !== 'walmart.com') return null;
  return /^\/ip\/(?:[^/]+\/)?(\d{4,})(?:\/|$)/.exec(u.pathname)?.[1] ?? null;
}

/** Raw text of the `<script id="__NEXT_DATA__">` block (bounded), else null. Linear scan, no regex over the page. */
function nextDataText(html: string): string | null {
  const id = html.indexOf('id="__NEXT_DATA__"');
  if (id < 0) return null;
  const gt = html.indexOf('>', id);
  const end = gt < 0 ? -1 : html.indexOf('</script>', gt);
  if (end < 0 || end - gt > MAX_NEXT_DATA_CHARS) return null;
  return html.slice(gt + 1, end);
}

/**
 * v0.21 Walmart fallback (its JSON-LD has no Product): the page's own item from `__NEXT_DATA__`
 * (`props.pageProps.initialData.data.product`), used only when its `usItemId` equals the `/ip/<id>` in the URL, so a
 * carousel or sponsored product is never read. Price = `priceInfo.currentPrice.price` in the instance currency.
 * @returns The extraction, or null when anything is missing or doesn't match.
 */
export function walmartFromNextData(html: string, u: URL, currency: string): Omit<Extracted, 'finalUrl'> | null {
  const want = walmartItemId(u);
  const text = want ? nextDataText(html) : null;
  if (!text) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const props = isObj(data) && isObj(data.props) ? data.props : null;
  const page = props && isObj(props.pageProps) ? props.pageProps : null;
  const initial = page && isObj(page.initialData) ? page.initialData : null;
  const d = initial && isObj(initial.data) ? initial.data : null;
  const p = d && isObj(d.product) ? d.product : null;
  if (!p || String(p.usItemId) !== want) return null;
  const info = isObj(p.priceInfo) ? p.priceInfo : null;
  const cur = info && isObj(info.currentPrice) ? info.currentPrice : null;
  if (!cur || typeof cur.currencyUnit !== 'string' || cur.currencyUnit.toUpperCase() !== currency) return null;
  const price = toCents(cur.price);
  const title = cleanText(p.name, 300);
  if (price === null || !title) return null;
  const was = info && isObj(info.wasPrice) ? toCents(info.wasPrice.price) : null;
  const images = isObj(p.imageInfo) && Array.isArray(p.imageInfo.allImages) ? p.imageInfo.allImages : [];
  const img = isObj(images[0]) ? images[0].url : null;
  return {
    title,
    brand: cleanText(p.brand, 120),
    category: null,
    gtin: pickGtin(p.upc),
    model: cleanText(p.model, 120),
    mpn: cleanText(p.model, 120) ?? undefined,
    externalId: want,
    priceCents: price,
    listPriceCents: was !== null && was > price ? was : null,
    inStock: p.availabilityStatus === 'IN_STOCK',
    imageUrl: imageUrl(img, u),
    unitQty: null,
    unitKind: null,
  };
}
