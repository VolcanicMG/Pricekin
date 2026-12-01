import type { SearchResult, Verdict } from '@/lib/types';

/**
 * A verified result card (AI search results and saved-search suggestions). Every field comes from our own DB or our own
 * page check, never from model text, except `reason` (plain text, ≤140 chars, rendered escaped).
 * `kind: 'product'` = a catalog product; `'page'` = a store page we checked but nobody tracks yet.
 */
export type AiCard = {
  kind: 'product' | 'page';
  productId: string | null;
  title: string;
  imageId: string | null;
  priceCents: number | null;
  currency: string;
  inStock: boolean | null;
  retailer: string | null;
  /** Clickable store link: a vouched listing URL (R1) or the page we checked in this run; else null (plain text). */
  storeUrl: string | null;
  /** camelcamelcamel link for Amazon items (link only; never fetched). */
  camelUrl: string | null;
  verdict: Verdict | null;
  ranges: { days: 30 | 90; lowCents: number; highCents: number }[];
  reason: string | null;
  checkedAt: string | null;
  /** Page cards only: the retailer has no listing this viewer can see and isn't admin-trusted ("New store" badge). */
  newStore: boolean;
};

/** `GET /api/search?ai=true`: rule-parser fields plus the agent's cards; `cards` null + `aiNote` when it fell back. */
export type AgentSearchResult = SearchResult & { cards: AiCard[] | null; aiNote: string | null };

/** A saved-search suggestion (v0.17): a checked page the owner can Track or dismiss. */
export type SuggestionCard = AiCard & { suggestionId: string; searchId: string; q: string };
