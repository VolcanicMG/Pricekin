import { singular } from './parse';

/** Hand-curated synonym groups; the first member is the canonical form. Lowercase, singular. */
const GROUPS: string[][] = [
  ['television', 'tv'],
  ['laptop', 'notebook'],
  ['phone', 'smartphone', 'cellphone', 'mobile'],
  ['earbud', 'in-ear headphones', 'earphone'],
  ['headphone', 'headset'],
  ['refrigerator', 'fridge'],
  ['sofa', 'couch'],
  ['sneaker', 'trainer', 'running shoe'],
  ['monitor', 'display'],
  ['vacuum', 'hoover'],
  ['stroller', 'pushchair', 'pram'],
  ['case', 'cover'],
  ['charger', 'power adapter'],
  ['cable', 'cord'],
  ['backpack', 'rucksack'],
  ['ssd', 'solid state drive'],
  ['hdd', 'hard drive'],
  ['smartwatch', 'smart watch'],
  ['coffee maker', 'coffee machine'],
  ['speaker', 'loudspeaker'],
  ['hoodie', 'sweatshirt'],
  ['mouse', 'mice'],
];

const GROUP_OF = new Map<string, string[]>();
for (const g of GROUPS) for (const w of g) if (!GROUP_OF.has(w)) GROUP_OF.set(w, g);
const groupOf = (term: string): string[] | undefined => GROUP_OF.get(term.toLowerCase()) ?? GROUP_OF.get(singular(term.toLowerCase()));

/** The synonym to try for `term` (another member of its group, plural-aware), or undefined. */
export function synonymOf(term: string): string | undefined {
  const g = groupOf(term);
  const self = GROUP_OF.has(term.toLowerCase()) ? term.toLowerCase() : singular(term.toLowerCase());
  return g?.find((x) => x !== self);
}

/** Every other member of `term`'s synonym group (empty when it has none). */
export function synonymsOf(term: string): string[] {
  const g = groupOf(term);
  const self = GROUP_OF.has(term.toLowerCase()) ? term.toLowerCase() : singular(term.toLowerCase());
  return g ? g.filter((x) => x !== self) : [];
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
