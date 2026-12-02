import { SafeFetchError } from '@/lib/net/safeFetch';
import { cleanText } from '../clean';
import { AMAZON_READ_STORES, amazonAsin, amazonProductUrl, retailerOf } from '../cleanUrl';
import { PageTooLargeError, RobotCheckError } from '../errors';
import type { Adapter, Extracted } from './types';
import { readText, toCents } from './util';

/** v0.22: byte cap for an Amazon product page (they run ~2 MB, close to MAX_HTML_BYTES). */
export const AMAZON_MAX_BYTES = 3 * 1024 * 1024;
/** Chars parsed after the product container's start; everything outside is ignored. */
const WINDOW = 1536 * 1024;
const TAG_MAX = 32 * 1024;
const ROBOT_MARKERS = ['<title>Robot Check</title>', '/errors/validateCaptcha', 'api-services-support@amazon.com'];

// the symbols each store's own prices carry; anything else (e.g. a converted price) is not a price we store
const SYMBOLS: Record<string, string[]> = { USD: ['$', 'US$'], CAD: ['$', 'CDN$', 'C$', 'CA$'], GBP: ['£'], AUD: ['$', 'A$', 'AU$'], EUR: ['€'] };

const ENTITY = /&(#\d{1,7}|#x[0-9a-f]{1,6}|amp|quot|apos|lt|gt|nbsp);/gi;
const NAMED: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

/** Decodes the HTML entities Amazon uses in text and attributes (numeric + the five basics + nbsp). */
export function decodeEntities(s: string): string {
  return s.replace(ENTITY, (m, e: string) => {
    const l = e.toLowerCase();
    if (l[0] !== '#') return NAMED[l] ?? m;
    const n = l[1] === 'x' ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

/** The opening tag containing index `i` (bounded), else ''. */
function tagAround(html: string, i: number): string {
  const start = html.lastIndexOf('<', i);
  const end = html.indexOf('>', i);
  return start < 0 || end < 0 || end - start > TAG_MAX ? '' : html.slice(start, end + 1);
}

/** A double-quoted attribute's raw value inside one tag, else null. `name` is a constant. */
function attr(tag: string, name: string): string | null {
  const i = tag.indexOf(` ${name}="`);
  if (i < 0) return null;
  const from = i + name.length + 3;
  const end = tag.indexOf('"', from);
  return end < 0 ? null : tag.slice(from, end);
}

/** Text of the element whose opening tag holds `marker` (up to its first child tag), decoded, else null. */
function textAfter(html: string, marker: string, from = 0, max = 4000): string | null {
  const i = html.indexOf(marker, from);
  if (i < 0) return null;
  const gt = html.indexOf('>', i);
  if (gt < 0) return null;
  const lt = html.indexOf('<', gt);
  return decodeEntities(html.slice(gt + 1, lt < 0 ? gt + 1 + max : Math.min(lt, gt + 1 + max)));
}

type Price = { cents: number; symbol: string };

/** "$1,299.00" / "1.299,00 €" -> cents + the non-numeric part (the currency symbol). */
function priceOf(text: string): Price | null {
  const t = text.replace(/ /g, ' ').trim();
  if (!t || t.length > 40 || !/\d/.test(t)) return null;
  const cents = toCents(t);
  return cents === null ? null : { cents, symbol: t.replace(/[\d.,\s]/g, '') };
}

/** The whole `<span>` element starting at `start` (nested spans counted), within `max` chars; '' if it doesn't close. */
function spanElement(html: string, start: number, max = 2000): string {
  const end = Math.min(html.length, start + max);
  let depth = 0;
  for (let i = start; i < end;) {
    const open = html.indexOf('<span', i);
    const close = html.indexOf('</span>', i);
    if (close < 0 || close >= end) return '';
    if (open >= 0 && open < close) {
      depth++;
      i = open + 5;
    } else {
      depth--;
      i = close + 7;
      if (depth <= 0) return html.slice(start, i);
    }
  }
  return '';
}

const TO_PAY = ['priceToPay', 'apexPriceToPay', 'apex-pricetopay-value'];

/**
 * The buy box's price-to-pay from the core price block: the earliest `a-price` span whose class has `priceToPay`,
 * `apexPriceToPay` or `apex-pricetopay-value`, read only inside that one element (never the struck List/Typical/Was
 * price or a per-unit price, which are other spans). Its `a-offscreen` text, else symbol + whole + fraction.
 */
function corePrice(html: string): Price | null {
  let core = -1;
  for (const id of ['id="corePriceDisplay_desktop_feature_div"', 'id="corePrice_feature_div"', 'id="corePrice_desktop"']) {
    core = html.indexOf(id);
    if (core >= 0) break;
  }
  if (core < 0) return null;
  const block = html.slice(core, core + 40_000);
  let at = -1;
  for (const cls of TO_PAY) {
    for (let i = block.indexOf(cls); i >= 0 && (at < 0 || i < at); i = block.indexOf(cls, i + 1)) {
      const tag = tagAround(block, i);
      const c = attr(tag, 'class');
      if (tag.startsWith('<span') && c && c.split(/\s+/).includes(cls)) {
        at = i;
        break;
      }
    }
  }
  if (at < 0) return null;
  const span = spanElement(block, block.lastIndexOf('<', at));
  if (!span) return null;
  const offscreen = textAfter(span, 'class="a-offscreen"');
  const off = offscreen ? priceOf(offscreen) : null;
  if (off) return off;
  const whole = textAfter(span, 'class="a-price-whole"');
  const frac = textAfter(span, 'class="a-price-fraction"');
  const sym = textAfter(span, 'class="a-price-symbol"');
  if (!whole || !/^\d[\d.,]*$/.test(whole.trim())) return null;
  const digits = whole.trim().replace(/[.,]$/, '').replace(/[.,]/g, '');
  const cents = toCents(`${digits}.${/^\d{2}$/.test(frac?.trim() ?? '') ? frac!.trim() : '00'}`);
  return cents === null ? null : { cents, symbol: (sym ?? '').trim() };
}

/**
 * The first buy-box group's price from the `twister-plus-buying-options-price-data` JSON: 'absent' when the page has
 * none, null when it's there but unusable (unparseable, not a NEW offer, e.g. subscribe-and-save, or no price).
 */
function twisterPrice(html: string): Price | null | 'absent' {
  const i = html.indexOf('twister-plus-buying-options-price-data');
  if (i < 0) return 'absent';
  const gt = html.indexOf('>', i);
  const end = gt < 0 ? -1 : html.indexOf('</', gt);
  if (end < 0 || end - gt > 64 * 1024) return null;
  let data: unknown;
  try {
    data = JSON.parse(decodeEntities(html.slice(gt + 1, end)));
  } catch {
    return null;
  }
  const group = (data as { desktop_buybox_group_1?: unknown })?.desktop_buybox_group_1;
  const first = Array.isArray(group) ? (group[0] as { priceAmount?: unknown; currencySymbol?: unknown; buyingOptionType?: unknown }) : null;
  if (!first || first.buyingOptionType !== 'NEW') return null;
  const cents = typeof first.priceAmount === 'number' ? toCents(first.priceAmount) : null;
  return cents === null ? null : { cents, symbol: typeof first.currencySymbol === 'string' ? first.currencySymbol.trim() : '' };
}

/** https://m.media-amazon.com/images/... only (the image pipeline fetches it), else null. */
function amazonImage(v: string | null): string | null {
  if (!v || v.length > 2048) return null;
  try {
    const u = new URL(decodeEntities(v));
    return u.protocol === 'https:' && u.hostname === 'm.media-amazon.com' && u.pathname.startsWith('/images/') ? u.href : null;
  } catch {
    return null;
  }
}

/** Main image: `#landingImage`'s `data-old-hires`, else the first (MAIN) colorImages `hiRes`, else its largest dynamic image, else that entry's `large`. */
function mainImage(html: string): string | null {
  const li = html.indexOf('id="landingImage"');
  const tag = li >= 0 ? tagAround(html, li) : '';
  const hires = amazonImage(attr(tag, 'data-old-hires'));
  if (hires) return hires;
  // only the first colorImages entry (the main image): it ends at its own "variant" key
  const ci = html.indexOf("'colorImages'");
  const first = ci < 0 ? '' : html.slice(ci, ci + 16 * 1024).split('"variant"')[0]!;
  const key = (k: string) => {
    const i = first.indexOf(`"${k}":"`);
    const end = i < 0 ? -1 : first.indexOf('"', i + k.length + 4);
    return end < 0 ? null : amazonImage(first.slice(i + k.length + 4, end));
  };
  const fromColor = key('hiRes');
  if (fromColor) return fromColor;
  const dyn = attr(tag, 'data-a-dynamic-image');
  if (dyn) {
    try {
      const sizes = JSON.parse(decodeEntities(dyn)) as Record<string, unknown>;
      const best = Object.entries(sizes)
        .map(([url, wh]) => ({ url, area: Array.isArray(wh) ? Number(wh[0]) * Number(wh[1]) : 0 }))
        .sort((a, b) => b.area - a.area)[0];
      const img = amazonImage(best?.url ?? null);
      if (img) return img;
    } catch {
      /* not JSON */
    }
  }
  return key('large');
}

/** The page's own ASIN: the buy box's hidden `ASIN` input, else null. */
function pageAsin(html: string): string | null {
  const i = html.indexOf('id="ASIN"');
  const v = i >= 0 ? attr(tagAround(html, i), 'value') : null;
  return v && /^[A-Z0-9]{10}$/i.test(v) ? v.toUpperCase() : null;
}

/** v0.23: the brand from the byline link ("Visit the Sony Store" / "Brand: Sony"), else null. Model numbers aren't read. */
export function bylineBrand(html: string): string | null {
  const t = textAfter(html, 'id="bylineInfo"', 0, 300)?.replace(/\s+/g, ' ').trim() ?? '';
  const m = /^Visit the (.{1,100}) Store$/i.exec(t) ?? /^Brand: ?(.{1,100})$/i.exec(t);
  return cleanText(m?.[1], 120);
}

/** True for Amazon's robot check / CAPTCHA page (only when no product title is present). */
export function isRobotCheck(html: string): boolean {
  return !html.includes('id="productTitle"') && ROBOT_MARKERS.some((m) => html.includes(m));
}

/**
 * v0.22: reads one Amazon product page's own buy box. The page's ASIN must equal the URL's; the price must be the
 * price-to-pay (core price block and/or the buy-box price JSON; if both exist they must agree) in the store's own
 * currency, which must be the instance currency. Ambiguous or missing -> null (no price beats a wrong one).
 * @param html The page, already bounded to AMAZON_MAX_BYTES.
 * @param u The canonical `/dp/<ASIN>` URL that was fetched.
 */
export function amazonFromHtml(html: string, u: URL, currency: string): Omit<Extracted, 'finalUrl'> | null {
  const want = amazonAsin(u.href);
  const store = AMAZON_READ_STORES[retailerOf(u.href)];
  if (!want || !store || store !== currency) return null;
  const title0 = html.indexOf('id="productTitle"');
  if (title0 < 0) return null;
  const dp = html.indexOf('id="dp"');
  const start = dp >= 0 && dp < title0 ? dp : Math.max(0, title0 - 256 * 1024);
  const page = html.slice(start, start + WINDOW);

  if (pageAsin(page) !== want) return null;
  const title = cleanText(textAfter(page, 'id="productTitle"'), 300);
  if (!title) return null;
  const a = corePrice(page);
  const t = twisterPrice(page);
  // buy-box data present but rejected: the core price can't be cross-checked, so no price
  if (t === null) return null;
  const b = t === 'absent' ? null : t;
  if (a && b && a.cents !== b.cents) return null;
  const price = a ?? b;
  if (!price || !(SYMBOLS[currency] ?? []).includes(price.symbol)) return null;
  const av = page.indexOf('id="availability"');
  // the first span is the visible message ("In Stock", "Currently unavailable."); scripts follow it
  const availability = av >= 0 ? (textAfter(page.slice(av, av + 3000), '<span') ?? '') : '';
  return {
    title,
    brand: bylineBrand(page),
    category: null,
    gtin: null,
    model: null,
    externalId: want,
    priceCents: price.cents,
    listPriceCents: null,
    inStock: !/unavailable|out of stock/i.test(availability),
    imageUrl: mainImage(page),
    unitQty: null,
    unitKind: null,
  };
}

/** v0.22 Amazon product pages (`/dp/<ASIN>` on a read store), fetched at their canonical URL. */
export const amazon: Adapter = {
  name: 'amazon',
  enabled: async () => true,
  matches: (u) => amazonProductUrl(u.href) !== null,
  async extract(u, f, signal, currency) {
    const canonical = amazonProductUrl(u.href);
    if (!canonical) throw new Error('not an Amazon product page');
    const store = AMAZON_READ_STORES[retailerOf(canonical)];
    if (store !== currency) throw new Error(`no usable price: ${retailerOf(canonical)} prices in ${store}, not ${currency}`);
    let res: Response;
    try {
      res = await f(canonical, { signal, maxBytes: AMAZON_MAX_BYTES, amazon: true });
    } catch (err) {
      if (err instanceof SafeFetchError && err.reason === 'too_large') throw new PageTooLargeError(err.message);
      // Amazon serves its automated-access page as a 503: a robot check (S-rules: never retried around)
      if (err instanceof Error && /^HTTP 503 /.test(err.message)) throw new RobotCheckError();
      throw err;
    }
    // a hop onto another Amazon store would price in its currency (politeFetch refuses it too)
    if (retailerOf(res.url || canonical) !== retailerOf(canonical)) {
      void res.body?.cancel().catch(() => {});
      throw new Error('no usable price: redirected to another Amazon store');
    }
    const html = await readText(res, AMAZON_MAX_BYTES);
    // S-rules: never solved or retried around
    if (isRobotCheck(html)) throw new RobotCheckError();
    const ex = amazonFromHtml(html, new URL(canonical), currency);
    if (!ex) throw new Error('no usable title/price/ASIN on the Amazon page');
    return { ...ex, finalUrl: res.url || canonical };
  },
};
