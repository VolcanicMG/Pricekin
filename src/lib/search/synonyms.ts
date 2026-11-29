/** Hand-curated synonym groups; the first member is the canonical form. Lowercase. */
const GROUPS: string[][] = [
  ['television', 'tv'],
  ['laptop', 'notebook'],
  ['phone', 'smartphone', 'cellphone'],
  ['earbuds', 'in-ear headphones', 'earphones'],
  ['headphones', 'headset'],
  ['refrigerator', 'fridge'],
  ['sofa', 'couch'],
  ['sneakers', 'trainers'],
  ['monitor', 'display'],
  ['vacuum', 'hoover'],
  ['stroller', 'pushchair'],
  ['cellphone', 'mobile'],
];

const BY_WORD = new Map<string, string>();
for (const g of GROUPS) for (const w of g) if (!BY_WORD.has(w)) BY_WORD.set(w, g.find((x) => x !== w)!);

/** The synonym to try for `term` (another member of its group), or undefined. */
export function synonymOf(term: string): string | undefined {
  return BY_WORD.get(term.toLowerCase());
}

/**
 * Rewrites `terms` with a synonym for every term that has one.
 * @returns The variant query text plus the swaps made, or null if nothing changed.
 */
export function expandTerms(terms: string[]): { text: string; swaps: [string, string][] } | null {
  const swaps: [string, string][] = [];
  const out = terms.map((t) => {
    const s = synonymOf(t);
    if (!s) return t;
    swaps.push([t, s]);
    return s;
  });
  return swaps.length ? { text: out.join(' '), swaps } : null;
}
