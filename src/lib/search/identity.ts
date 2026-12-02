// v0.23 store comparison: is a checked page the same product? Deterministic, no AI, no I/O.
import { gtinKey, normalizeGtin } from '@/lib/ingest/adapters/util';

/** What we know about a product's identity (all from pages we read ourselves). */
export type Identity = { title: string; brand: string | null; gtin: string | null; mpn: string | null; model: string | null };
/** `exact`: same GTIN, or same brand + MPN. `likely`: same brand + a shared model token. `possible`: anything else. */
export type MatchTier = 'exact' | 'likely' | 'possible';

const words = (s: string): string[] => s.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const squash = (s: string | null): string => (s ? words(s).join('') : '');

// sizes, units, counts and ordinals ("12oz", "6qt", "1.5l", "4-pack", "10th") are never model tokens
const UNIT = /^\d+(?:\.\d+)?(?:oz|floz|fl|ounces?|qt|qts|quarts?|pt|pints?|gal|gallons?|lbs?|pounds?|g|kg|mg|ml|cl|l|liters?|litres?|in|inch|inches|ft|feet|cm|mm|m|gb|tb|mb|w|kw|v|mah|wh|hz|khz|mhz|ghz|ct|pk|packs?|pcs?|pieces?|count|cups?|x|k|p|mp|yd|sq|st|nd|rd|th)$/;
const YEAR = /^(?:19|20)\d{2}$/;
const DIMENSION = /^\d+(?:x|in)\d+(?:x\d+)?$/;

// a bare number followed by one of these is a quantity ("10000 mAh", "50000 lumens"), not a model number
const QUANTITY_WORD = /^(?:pieces?|pcs?|pc|count|ct|packs?|pk|mah|w|watts?|kw|v|volts?|lumens?|lm|ml|l|oz|g|kg|mg|lbs?|ft|in|inch|inches|mm|cm|m|gb|tb|mb|rpm|btu|sheets?|ply|cal|calories|hz|dpi|mp|sq|yards?|feet|cups?|servings?|capsules?|tablets?|pods?|bags?|rolls?)$/;

/**
 * Model tokens in some text: ASCII alphanumeric after dropping `-`/`.` inside a token, mixing letters and digits with
 * ≥4 chars (`WH-1000XM5` → `wh1000xm5`), or a bare number of ≥5 digits not followed by a unit/count word (`21371`, but
 * not `10000 mAh`). Sizes, units, counts, ordinals, years and dimensions (`12oz`, `6qt`, `10th`, `2024`, `12x12`) never.
 */
export function modelTokens(...texts: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    const raws = text.normalize('NFKC').split(/[^\p{L}\p{N}.\-]+/u).map((r) => r.replace(/^[.\-]+|[.\-]+$/g, '').toLowerCase()).filter(Boolean);
    raws.forEach((low, i) => {
      if (UNIT.test(low.replace(/-/g, ''))) return;
      const t = low.replace(/[.\-]/g, '');
      if (!/^[a-z0-9]+$/.test(t) || UNIT.test(t) || YEAR.test(t) || DIMENSION.test(t)) return;
      const mixed = t.length >= 4 && /\d/.test(t) && /[a-z]/.test(t);
      const number = /^\d{5,}$/.test(t) && !QUANTITY_WORD.test(raws[i + 1] ?? '');
      if (mixed || number) out.add(t);
    });
  }
  return out;
}

/** True when one brand's words start the other's ("LEGO" ~ "LEGO System A/S", "Instant Pot" ~ "Instant Pot"). */
function brandWordsMatch(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return s.every((w, i) => l[i] === w);
}

/**
 * Same brand: both brands given and matching (case/punctuation-insensitive, one may extend the other), or one side
 * has no brand and its title starts with the other's brand. Two different brands never match.
 */
export function sameBrand(a: Identity, b: Identity): boolean {
  if (a.brand && b.brand) return brandWordsMatch(words(a.brand), words(b.brand));
  const [has, lacks] = a.brand ? [a, b] : b.brand ? [b, a] : [null, null];
  if (!has || !lacks) return false;
  const bw = words(has.brand!);
  return bw.length > 0 && bw.every((w, i) => words(lacks.title)[i] === w);
}

/** An MPN that can identify a product: ≥4 chars squashed, with a digit (not a series name like `IDEAS`). */
const usableMpn = (m: string | null): string | null => {
  const q = squash(m);
  return q.length >= 4 && /\d/.test(q) ? q : null;
};

/**
 * Scores a checked page against the product: `exact` on equal GTINs (any length; check digit, placeholder and
 * restricted-prefix rules in `normalizeGtin`) or the same brand (both given) + the same usable MPN; when both GTINs are
 * valid and differ, anything short of that brand + MPN match is `possible` (colour/size variants carry their own
 * UPCs); otherwise `likely` on the same brand plus a shared model token (title, model or MPN); else `possible`.
 */
export function matchTier(product: Identity, page: Identity): MatchTier {
  const g1 = normalizeGtin(product.gtin);
  const g2 = normalizeGtin(page.gtin);
  if (g1 && g2 && gtinKey(g1) === gtinKey(g2)) return 'exact';
  if (!sameBrand(product, page)) return 'possible';
  const m1 = usableMpn(product.mpn);
  if (m1 && m1 === usableMpn(page.mpn) && product.brand && page.brand) return 'exact';
  if (g1 && g2) return 'possible';
  const t1 = modelTokens(product.title, product.model, product.mpn);
  for (const t of modelTokens(page.title, page.model, page.mpn)) if (t1.has(t)) return 'likely';
  return 'possible';
}
