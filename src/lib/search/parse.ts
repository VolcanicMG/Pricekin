import type { ParsedQuery } from '@/lib/types';
import { CATEGORIES, CATEGORY_KEYWORDS } from './categories';

const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?`;
const num = (m: string, frac?: string): number => Number(m.replaceAll(',', '') + (frac ? `.${frac}` : ''));
const STOP = new Set(['a', 'an', 'the', 'for', 'with', 'and', 'of', 'to', 'in', 'on', 'me', 'my', 'best', 'cheap', 'good', 'new']);
const MAX_CENTS = 1e9;

const cents = (n: number): number | undefined => {
  const c = Math.round(n * 100);
  return Number.isFinite(c) && c >= 0 && c <= MAX_CENTS ? c : undefined;
};

/**
 * Rule-based query parser (no AI): price caps ("under $50", "$20-$40", "< 100", "over 30"),
 * specs (65", 65 inch, 1tb, 16gb ram, 144hz), category words and remaining search terms.
 * Specs and price phrases are removed from `terms`; category words stay (the category filter is additive).
 */
export function parseQuery(raw: string): ParsedQuery {
  let s = ` ${raw.normalize('NFC').toLowerCase()} `;
  const specs: Record<string, string> = {};
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void): void => {
    const m = re.exec(s);
    if (m) {
      fn(m);
      s = s.replace(re, ' ');
    }
  };

  take(/(\d+(?:\.\d+)?)\s*(?:inch(?:es)?\b|in\b|["”″]|'')/, (m) => (specs.size = `${m[1]}in`));
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(tb|gb)\b(?:\s*(ram|memory)\b)?/g)) specs[m[3] ? 'ram' : 'storage'] ??= `${m[1]}${m[2]}`;
  s = s.replace(/(\d+(?:\.\d+)?)\s*(tb|gb)\b(?:\s*(ram|memory)\b)?/g, ' ');
  take(/(\d+)\s*hz\b/, (m) => (specs.refresh = `${m[1]}hz`));

  let minCents: number | undefined;
  let maxCents: number | undefined;
  // Range needs a $ or currency word so "1-2" or model numbers are not read as prices.
  take(new RegExp(String.raw`\$\s?${NUM}\s*(?:-|–|to)\s*\$?\s?${NUM}|${NUM}\s*(?:-|–|to)\s*\$\s?${NUM}|${NUM}\s*(?:-|–|to)\s*${NUM}\s*(?:dollars|bucks|usd)\b`), (m) => {
    const nums: number[] = [];
    for (let i = 1; i + 1 < m.length; i += 2) if (m[i] !== undefined) nums.push(num(m[i]!, m[i + 1]));
    const [a, b] = nums;
    if (a !== undefined && b !== undefined) {
      minCents = cents(Math.min(a, b));
      maxCents = cents(Math.max(a, b));
    }
  });
  take(new RegExp(String.raw`(?:under|below|less than|up to|cheaper than|max|<=|<)\s*\$?\s?${NUM}`), (m) => (maxCents = cents(num(m[1]!, m[2]))));
  take(new RegExp(String.raw`(?:over|above|more than|at least|min|>=|>)\s*\$?\s?${NUM}`), (m) => (minCents = cents(num(m[1]!, m[2]))));

  const seen = new Set<string>();
  const terms = s
    .split(/[^\p{L}\p{N}'-]+/u)
    .map((t) => t.replace(/^[-']+|[-']+$/g, ''))
    .filter((t) => t && !STOP.has(t) && !seen.has(t) && seen.add(t))
    .map((t) => t.slice(0, 40))
    .slice(0, 10);

  const has = (k: string) => (k.includes(' ') ? s.includes(` ${k}`) : terms.includes(k) || terms.includes(`${k}s`));
  const category = CATEGORIES.find((c) => CATEGORY_KEYWORDS[c].some(has));

  const out: ParsedQuery = { terms, specs };
  if (category) out.category = category;
  if (minCents !== undefined) out.minCents = minCents;
  if (maxCents !== undefined) out.maxCents = maxCents;
  return out;
}
