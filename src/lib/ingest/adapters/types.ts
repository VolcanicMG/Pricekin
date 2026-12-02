/** What an adapter pulls from one retailer page/API response. Text is already cleaned (H10). */
export type Extracted = {
  title: string;
  brand: string | null;
  category: string | null;
  gtin: string | null;
  model: string | null;
  /** v0.23: manufacturer part number, when the page names one (identity hint for store comparison). */
  mpn?: string;
  externalId: string | null;
  priceCents: number;
  listPriceCents: number | null;
  inStock: boolean;
  imageUrl: string | null;
  unitQty: number | null;
  unitKind: string | null;
  /** URL of the page/API response after redirects (R1: check.ts refuses a listing that redirects off-retailer). */
  finalUrl?: string;
  /** v0.21: the chosen JSON-LD offer's own `url` (else its seller's), absolute; absent when the page gives none. */
  offerUrl?: string | null;
};

import type { PoliteFetch } from '../politeFetch';

/** One retailer source. `extract` throws BlockedError/GoneError/Error; never follows redirects itself. */
export type Adapter = {
  name: 'jsonld' | 'shopify' | 'amazon';
  enabled(): Promise<boolean>;
  matches(u: URL): boolean;
  extract(u: URL, f: PoliteFetch, signal: AbortSignal, currency: string): Promise<Extracted>;
};
