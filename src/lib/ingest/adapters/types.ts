/** What an adapter pulls from one retailer page/API response. Text is already cleaned (H10). */
export type Extracted = {
  title: string;
  brand: string | null;
  category: string | null;
  gtin: string | null;
  model: string | null;
  externalId: string | null;
  priceCents: number;
  listPriceCents: number | null;
  inStock: boolean;
  imageUrl: string | null;
  unitQty: number | null;
  unitKind: string | null;
  /** URL of the page/API response after redirects (R1: check.ts refuses a listing that redirects off-retailer). */
  finalUrl?: string;
};

import type { PoliteFetch } from '../politeFetch';

/** One retailer source. `extract` throws BlockedError/GoneError/Error; never follows redirects itself. */
export type Adapter = {
  name: 'jsonld' | 'shopify';
  enabled(): Promise<boolean>;
  matches(u: URL): boolean;
  extract(u: URL, f: PoliteFetch, signal: AbortSignal, currency: string): Promise<Extracted>;
};
