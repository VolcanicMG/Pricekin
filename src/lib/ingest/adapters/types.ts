/** What an adapter pulls from one retailer page/API response. Text is already cleaned (H10). */
export type Extracted = {
  /** Which adapter produced this; API sources are trusted for cross-retailer GTIN matching (v0.6). */
  source: 'jsonld' | 'shopify' | 'bestbuy' | 'ebay';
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
};

import type { PoliteFetch } from '../politeFetch';

/** One retailer source. `extract` throws BlockedError/GoneError/Error; never follows redirects itself. */
export type Adapter = {
  name: 'jsonld' | 'shopify' | 'bestbuy' | 'ebay';
  enabled(): Promise<boolean>;
  matches(u: URL): boolean;
  extract(u: URL, f: PoliteFetch, signal: AbortSignal): Promise<Extracted>;
};
