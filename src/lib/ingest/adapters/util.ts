import { cleanText } from '../clean';
import { MAX_HTML_BYTES } from '../caps';

/** Reads a response body as text, truncated to the HTML/JSON size budget (H12). */
export async function readText(res: Response, max = MAX_HTML_BYTES): Promise<string> {
  const t = await res.text();
  return t.length > max ? t.slice(0, max) : t;
}

/** Parses JSON text or throws a plain Error. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('invalid JSON');
  }
}

/** Largest price we store, in cents (fits the int column with headroom). */
export const MAX_CENTS = 2_000_000_000;

/** "19.99", "$1,299.00", 19.99, "1.299,00" -> integer cents; null if not a sane positive price (no negatives, no 0). */
export function toCents(v: unknown): number | null {
  let s: string;
  if (typeof v === 'number') s = String(v);
  else if (typeof v === 'string') {
    if (v.includes('-')) return null;
    s = v.replace(/[^\d.,]/g, '');
  } else return null;
  if (!s) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  // 0 means "unavailable" on many sites: not a price
  if (!Number.isFinite(n) || n <= 0 || n > MAX_CENTS / 100) return null;
  // sub-cent rounds to 0: not a price (would be a false $0.00 drop)
  const c = Math.round(n * 100);
  return c >= 1 ? c : null;
}

/**
 * A GTIN-8/12/13/14 as digits (spaces and dashes dropped) when its GS1 check digit is valid, else null. Other characters
 * or lengths are refused, not stripped. Placeholders (one repeated digit, e.g. all zeros) and store-internal
 * restricted-circulation numbers (as GTIN-13: `020–029`, `040–049`, `200–299`, i.e. also UPC number systems 2 and 4)
 * are refused: they don't name one product across stores.
 */
export function normalizeGtin(v: unknown): string | null {
  const s = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : typeof v === 'string' ? v.trim().replace(/[\s-]/g, '') : '';
  if (!/^(\d{8}|\d{12,14})$/.test(s) || /^(\d)\1*$/.test(s)) return null;
  if (/^(0[24]|2)/.test(s.padStart(14, '0').slice(1))) return null;
  // GS1: weights 3,1,3,… from the digit left of the check digit
  let sum = 0;
  for (let i = s.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(s[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(s[s.length - 1]) ? s : null;
}

/** Same GTIN in any of its lengths (GTIN-12 `x` == GTIN-13 `0x` == GTIN-14 `00x`). */
export const gtinKey = (g: string): string => g.padStart(14, '0');

/** First valid GTIN among candidates (`normalizeGtin`). */
export function pickGtin(...c: unknown[]): string | null {
  for (const v of c) {
    const g = normalizeGtin(v);
    if (g) return g;
  }
  return null;
}

/** http(s) image URL resolved against the page, or null. */
export function imageUrl(v: unknown, base: URL): string | null {
  const s = cleanText(v, 2048);
  if (!s) return null;
  try {
    const u = new URL(s, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}
