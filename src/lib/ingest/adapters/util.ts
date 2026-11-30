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

/** First valid 8-14 digit GTIN among candidates. */
export function pickGtin(...c: unknown[]): string | null {
  for (const v of c) {
    const d = typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\D/g, '') : '';
    if (d.length >= 8 && d.length <= 14) return d;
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
