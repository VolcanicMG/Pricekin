import type { ParsedQuery } from '@/lib/types';
import { CATEGORIES, CATEGORY_KEYWORDS } from './categories';

const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(k\b)?`;
// A number followed by one of these is a spec, not a price ("over 27 inch", "under 2tb").
const NOT_UNIT = String.raw`(?!\d|[.,]\d|\s*(?:inch|in\b|["”″]|''|tb|gb|mb|hz|p\b|mm|cm|ft|w\b|mah|%))`;
const CUR = String.raw`(?:\s*(?:dollars?|bucks|usd))?`;
const num = (m: string, frac?: string, k?: string): number => Number(m.replaceAll(',', '') + (frac ? `.${frac}` : '')) * (k ? 1000 : 1);
const STOP = new Set([
  'a', 'an', 'the', 'for', 'with', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'me', 'my', 'i', 'is', 'are', 'that', 'some',
  'best', 'good', 'new', 'buy', 'want', 'need', 'looking', 'find', 'show', 'deal', 'deals', 'sale', 'price', 'priced',
  'dollars', 'dollar', 'bucks', 'usd', 'inch', 'inches', 'size', 'ish', 'around', 'about', 'over', 'under', 'below', 'above',
]);
const MAX_CENTS = 1e9;

/** Curated brands (display form). Matched as whole words; multi-word ones by phrase. */
export const BRANDS = [
  'Sony', 'Samsung', 'LG', 'Apple', 'Google', 'Microsoft', 'Dell', 'HP', 'Lenovo', 'Asus', 'Acer', 'MSI', 'Razer', 'Logitech',
  'Bose', 'JBL', 'Sennheiser', 'Beats', 'Anker', 'Sonos', 'TCL', 'Hisense', 'Vizio', 'Panasonic', 'Philips', 'Toshiba', 'Sharp',
  'Canon', 'Nikon', 'Fujifilm', 'GoPro', 'DJI', 'Nintendo', 'Xiaomi', 'OnePlus', 'Motorola', 'Garmin', 'Fitbit', 'Dyson',
  'Roborock', 'iRobot', 'KitchenAid', 'Ninja', 'Breville', 'Keurig', 'Nespresso', 'Cuisinart', 'DeWalt', 'Makita', 'Milwaukee',
  'Bosch', 'Ryobi', 'Nike', 'Adidas', 'New Balance', 'Puma', 'Asics', 'Hoka', 'Patagonia', 'The North Face', 'Lego', 'Corsair',
  'Kingston', 'SanDisk', 'Crucial', 'Seagate', 'Western Digital', 'Synology', 'Netgear', 'TP-Link', 'Eero', 'Yeti', 'Weber',
] as const;
const COLORS = ['rose gold', 'space gray', 'black', 'white', 'silver', 'gray', 'grey', 'red', 'blue', 'green', 'pink', 'purple', 'gold', 'yellow', 'orange', 'beige', 'brown', 'navy'];
const RESOLUTIONS: [RegExp, string][] = [
  [/\b(?:8k)\b/, '8K'],
  [/\b(?:4k|uhd|2160p|ultra hd)\b/, '4K'],
  [/\b(?:1440p|qhd|2k)\b/, '1440p'],
  [/\b(?:1080p|fhd|full hd)\b/, '1080p'],
  [/\b720p\b/, '720p'],
];
const PANELS: [RegExp, string][] = [[/\bmini[\s-]?led\b/, 'Mini-LED'], [/\boled\b/, 'OLED'], [/\bqled\b/, 'QLED'], [/\bips\b/, 'IPS']];
const CONNECTIVITY: [RegExp, string][] = [[/\b(?:true )?wireless\b/, 'wireless'], [/\bbluetooth\b/, 'bluetooth'], [/\bwi-?fi\b/, 'wifi'], [/\busb[\s-]?c\b/, 'usb-c']];
const CHEAPEST = /\b(?:cheapest|cheap|budget|affordable|inexpensive|lowest price|low cost)\b/;
// Named products keep their word as a search term even though they also signal a category.
const NAMED = new Set(['iphone', 'macbook', 'chromebook', 'airpod', 'playstation', 'xbox', 'nintendo', 'gopro', 'lego']);

const cents = (n: number): number | undefined => {
  const c = Math.round(n * 100);
  return Number.isFinite(c) && c >= 0 && c <= MAX_CENTS ? c : undefined;
};
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Crude English singular: "tvs"→"tv", "batteries"→"battery", "boxes"→"box"; short words and "-ss" are left alone. */
export function singular(w: string): string {
  if (w.length < 3 || w.endsWith('ss') || w.endsWith('us')) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (/(?:ss|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/**
 * Rule-based query parser (no AI). Pulls out, in order: price phrases ("under $500", "less than 500 bucks",
 * "between 200 and 400", "around $300" = ±15%, "$300ish", "$1.5k"), specs (size, storage, ram, refresh,
 * resolution, panel, connectivity, brand, colour), "cheapest"/"budget" (`specs.sort = 'cheapest'`) and the
 * category. Whatever is left (minus stop words and the category's own generic words) becomes `terms`.
 */
export function parseQuery(raw: string): ParsedQuery {
  let s = ` ${raw.normalize('NFC').toLowerCase().replace(/[“”]/g, '"')} `;
  const specs: Record<string, string> = {};
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void): boolean => {
    const m = re.exec(s);
    if (!m) return false;
    fn(m);
    s = s.replace(re, ' ');
    return true;
  };

  let minCents: number | undefined;
  let maxCents: number | undefined;
  const around = (n: number) => {
    minCents = cents(n * 0.85);
    maxCents = cents(n * 1.15);
  };
  const range = (m: RegExpExecArray) => {
    const nums: number[] = [];
    for (let i = 1; i + 2 < m.length; i += 3) if (m[i] !== undefined) nums.push(num(m[i]!, m[i + 1], m[i + 2]));
    const [a, b] = nums;
    if (a !== undefined && b !== undefined) {
      minCents = cents(Math.min(a, b));
      maxCents = cents(Math.max(a, b));
    }
  };
  const P = String.raw`\$?\s?${NUM}`;
  // Ranges need "between", a $ or a currency word, so "1-2" or model numbers are not read as prices.
  if (!take(new RegExp(String.raw`\b(?:between|from)\s*${P}${CUR}\s*(?:and|-|–|to)\s*${P}${NOT_UNIT}${CUR}`), range))
    take(new RegExp(String.raw`\$\s?${NUM}\s*(?:-|–|to)\s*\$?\s?${NUM}${NOT_UNIT}|${NUM}\s*(?:-|–|to)\s*\$\s?${NUM}|${NUM}\s*(?:-|–|to)\s*${NUM}\s*(?:dollars|bucks|usd)\b`), range);
  if (!take(new RegExp(String.raw`(?:under|below|less than|lower than|up to|cheaper than|no more than|not more than|at most|max(?:imum)?|within|<=|<)\s*${P}${NOT_UNIT}${CUR}`), (m) => (maxCents = cents(num(m[1]!, m[2], m[3])))))
    take(new RegExp(String.raw`${P}${CUR}\s*(?:or less|or under|or below|max)\b`), (m) => (maxCents = cents(num(m[1]!, m[2], m[3]))));
  take(new RegExp(String.raw`(?:over|above|more than|at least|min(?:imum)?|starting at|>=|>)\s*${P}${NOT_UNIT}${CUR}`), (m) => (minCents = cents(num(m[1]!, m[2], m[3]))));
  if (minCents === undefined && maxCents === undefined) {
    const approx = take(new RegExp(String.raw`(?:around|about|approx(?:imately)?|roughly|near|~)\s*${P}${NOT_UNIT}${CUR}`), (m) => around(num(m[1]!, m[2], m[3])))
      || take(new RegExp(String.raw`${P}\s*-?ish\b`), (m) => around(num(m[1]!, m[2], m[3])));
    // A bare "$300" or "300 bucks" reads as a budget.
    if (!approx)
      take(new RegExp(String.raw`\$\s?${NUM}${CUR}|${NUM}\s*(?:dollars|bucks|usd)\b`), (m) => (maxCents = cents(num(m[1] ?? m[4]!, m[2] ?? m[5], m[3] ?? m[6]))));
  }

  take(/(\d+(?:\.\d+)?)(?:\s*-?\s*(?:inch(?:es)?\b|"|″|'')|in\b)/, (m) => (specs.size = `${m[1]}in`));
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(tb|gb)\b(?:\s*(?:of\s*)?(ram|memory)\b)?/g)) specs[m[3] ? 'ram' : 'storage'] ??= `${m[1]}${m[2]}`;
  s = s.replace(/(\d+(?:\.\d+)?)\s*(tb|gb)\b(?:\s*(?:of\s*)?(ram|memory)\b)?/g, ' ');
  take(/(\d+)\s*hz\b/, (m) => (specs.refresh = `${m[1]}hz`));
  for (const [re, v] of RESOLUTIONS) if (take(re, () => (specs.resolution = v))) break;
  for (const [re, v] of PANELS) if (take(re, () => (specs.panel = v))) break;
  const conn = CONNECTIVITY.filter(([re]) => take(re, () => {})).map(([, v]) => v);
  if (conn.length) specs.connectivity = conn.join(', ');
  for (const b of BRANDS) if (take(new RegExp(String.raw`(?<![\p{L}\p{N}])${esc(b.toLowerCase())}(?![\p{L}\p{N}])`, 'u'), () => (specs.brand = b))) break;
  for (const c of COLORS) if (take(new RegExp(String.raw`\b${c}\b`), () => (specs.color = c === 'grey' ? 'gray' : c))) break;
  if (take(CHEAPEST, () => {})) specs.sort = 'cheapest';

  const seen = new Set<string>();
  const words = s
    .split(/[^\p{L}\p{N}'-]+/u)
    .map((t) => t.replace(/^[-']+|[-']+$/g, ''))
    .filter((t) => t && !STOP.has(t) && !seen.has(t) && seen.add(t))
    .map((t) => t.slice(0, 40));

  const isKw = (c: (typeof CATEGORIES)[number], w: string) => CATEGORY_KEYWORDS[c].includes(w) || CATEGORY_KEYWORDS[c].includes(singular(w));
  const brandWord = specs.brand?.toLowerCase();
  let category: string | undefined = CATEGORIES.find((c) => words.some((w) => isKw(c, w)) || (brandWord !== undefined && isKw(c, brandWord)) || CATEGORY_KEYWORDS[c].some((k) => k.includes(' ') && s.includes(` ${k}`)));
  // A screen size of 40"+ or a TV panel with no other category word is a TV.
  if (!category && (Number.parseFloat(specs.size ?? '0') >= 40 || specs.panel === 'OLED' || specs.panel === 'QLED' || specs.panel === 'Mini-LED')) category = 'tv';
  // The category captures its generic words; keep named products ("iphone") as terms.
  const kws = category ? (CATEGORY_KEYWORDS[category as (typeof CATEGORIES)[number]] ?? []) : [];
  const phraseWords = new Set(kws.filter((k) => k.includes(' ') && s.includes(` ${k}`)).flatMap((k) => k.split(' ')));
  const generic = (w: string) => (kws.includes(w) || kws.includes(singular(w)) || phraseWords.has(singular(w))) && !NAMED.has(singular(w));
  const terms = words.filter((w) => !generic(w)).slice(0, 10);

  const out: ParsedQuery = { terms, specs };
  if (category) out.category = category;
  if (minCents !== undefined) out.minCents = minCents;
  if (maxCents !== undefined) out.maxCents = maxCents;
  return out;
}

/** Specs that must match the product text (filters); the rest (colour, connectivity, unknown keys) only boost rank. */
const HARD = new Set(['size', 'storage', 'ram', 'refresh', 'resolution', 'panel', 'brand']);
const RES_PATTERNS: Record<string, string> = {
  '8K': String.raw`\m8k\M`,
  '4K': String.raw`\m(4k|uhd|2160p|ultra hd)\M`,
  '1440p': String.raw`\m(1440p|qhd|2k)\M`,
  '1080p': String.raw`\m(1080p|fhd|full hd)\M`,
  '720p': String.raw`\m720p\M`,
};
const CONN_PATTERNS: Record<string, string> = { wireless: 'wireless|bluetooth|cordless', bluetooth: 'bluetooth|wireless', wifi: 'wi-?fi|wireless', 'usb-c': String.raw`usb[- ]?c|type[- ]?c` };

/**
 * Postgres (ARE, case-insensitive `~*`) patterns for the parsed specs, split into hard filters and soft boosts.
 * Every pattern is built from parser-controlled pieces or escaped values, and is passed as a SQL parameter.
 */
export function specPatterns(specs: Record<string, string>): { hard: string[]; soft: string[]; labels: string[] } {
  const hard: string[] = [];
  const soft: string[] = [];
  const labels: string[] = [];
  for (const [k, raw] of Object.entries(specs)) {
    const v = String(raw).toLowerCase().trim();
    const n = /\d+(?:\.\d+)?/.exec(v)?.[0];
    let pat: string | null = null;
    if (k === 'size' && n) pat = String.raw`\m${esc(n)}(\.0)?\s*-?\s*("|”|''|inch|in\M|class)`;
    else if ((k === 'storage' || k === 'ram') && n && /tb|gb/.test(v)) pat = String.raw`\m${esc(n)}\s*${/tb/.test(v) ? 'tb' : 'gb'}\M`;
    else if (k === 'refresh' && n) pat = String.raw`\m${esc(n)}\s*hz\M`;
    else if (k === 'resolution') pat = RES_PATTERNS[RESOLUTIONS.find(([re]) => re.test(v))?.[1] ?? ''] ?? null;
    else if (k === 'panel') pat = PANELS.find(([re]) => re.test(v)) ? String.raw`\m${v.includes('mini') ? String.raw`mini[\s-]?led` : esc(v)}\M` : null;
    else if (k === 'brand' && v) pat = String.raw`\m${esc(v)}\M`;
    else if (k === 'connectivity') pat = v.split(/,\s*/).map((c) => CONN_PATTERNS[c] ?? esc(c)).join('|');
    else if (k === 'sort') continue;
    else if (v) pat = String.raw`\m${esc(n ?? v)}`;
    if (!pat) continue;
    if (HARD.has(k)) {
      hard.push(pat);
      labels.push(k === 'size' ? `${n}"` : String(raw));
    } else soft.push(pat);
  }
  return { hard, soft, labels };
}
