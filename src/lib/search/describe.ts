import type { ParsedQuery } from '@/lib/types';

const CATEGORY_LABEL: Record<string, [one: string, many: string]> = {
  tv: ['TV', 'TVs'], laptops: ['Laptop', 'laptops'], phones: ['Phone', 'phones'], headphones: ['Headphones', 'headphones'],
  audio: ['Audio', 'speakers'], cameras: ['Camera', 'cameras'], gaming: ['Gaming', 'gaming gear'], storage: ['Storage', 'drives'],
  computers: ['Computers', 'computer gear'], appliances: ['Appliance', 'appliances'], kitchen: ['Kitchen', 'kitchen items'],
  home: ['Home', 'home items'], furniture: ['Furniture', 'furniture'], tools: ['Tools', 'tools'], toys: ['Toys', 'toys'],
  books: ['Books', 'books'], clothing: ['Clothing', 'clothes'], shoes: ['Shoes', 'shoes'], sports: ['Sports', 'sports gear'],
  outdoors: ['Outdoors', 'outdoor gear'], beauty: ['Beauty', 'beauty products'], health: ['Health', 'health products'],
  grocery: ['Grocery', 'groceries'], pets: ['Pets', 'pet supplies'], automotive: ['Automotive', 'car parts'], office: ['Office', 'office supplies'],
};
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const dollars = (c: number): string => `$${(c / 100).toLocaleString('en-US', { maximumFractionDigits: c % 100 ? 2 : 0 })}`;

/** One spec in plain words ("65\"", "1 TB", "16 GB RAM", "144 Hz", "Wireless"). */
function specWord(k: string, v: string): string | null {
  const n = /^\d+(?:\.\d+)?/.exec(v)?.[0];
  if (k === 'sort') return v === 'cheapest' ? 'cheapest first' : null;
  if (k === 'size' && n && v.endsWith('in')) return `${n}"`;
  if (k === 'storage' && n) return `${n} ${v.slice(n.length).toUpperCase()}`;
  if (k === 'ram' && n) return `${n} ${v.slice(n.length).toUpperCase()} RAM`;
  if (k === 'refresh' && n) return `${n} Hz`;
  if (k === 'connectivity') return v.split(/,\s*/).map((c) => (c === 'usb-c' ? 'USB-C' : c === 'wifi' ? 'Wi-Fi' : cap(c))).join(', ');
  return cap(v);
}

/** The price constraint in words: "under $500", "$200–$400", "over $30". */
export function priceWords(p: Pick<ParsedQuery, 'minCents' | 'maxCents'>): string | null {
  if (p.minCents !== undefined && p.maxCents !== undefined) return `${dollars(p.minCents)}–${dollars(p.maxCents)}`;
  if (p.maxCents !== undefined) return `under ${dollars(p.maxCents)}`;
  if (p.minCents !== undefined) return `over ${dollars(p.minCents)}`;
  return null;
}

/**
 * "Understood as" chips in plain words, category first: `["TV", "4K", "under $500"]`.
 * Unknown categories and spec keys (AI rewrites) still show, capitalised.
 */
export function describeParsed(p: ParsedQuery): string[] {
  const out: string[] = [];
  if (p.category) out.push(CATEGORY_LABEL[p.category]?.[0] ?? cap(p.category));
  const specs = Object.entries(p.specs);
  const brand = specs.find(([k]) => k === 'brand');
  if (brand) out.push(brand[1]);
  for (const [k, v] of specs) if (k !== 'brand') { const w = specWord(k, v); if (w) out.push(w); }
  out.push(...p.terms.map((t) => `“${t}”`));
  const price = priceWords(p);
  if (price) out.push(price);
  return out;
}

/** What was looked for, as a noun phrase: "4K OLED TVs under $500", "Sony headphones", "“zyxel” matches". */
export function lookingFor(p: ParsedQuery): string {
  const specs = Object.entries(p.specs).filter(([k]) => k !== 'sort' && k !== 'color');
  const brand = specs.find(([k]) => k === 'brand')?.[1];
  const adj = specs.filter(([k]) => k !== 'brand').map(([k, v]) => specWord(k, v)).filter(Boolean);
  const noun = p.category ? (CATEGORY_LABEL[p.category]?.[1] ?? p.category) : p.terms.length ? 'matches' : 'products';
  const words = [brand, ...adj, ...p.terms.map((t) => `“${t}”`), noun, priceWords(p)].filter(Boolean);
  return words.join(' ');
}
