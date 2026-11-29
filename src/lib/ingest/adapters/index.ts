import { BlockedError } from '../errors';
import type { PoliteFetch } from '../politeFetch';
import { jsonld } from './jsonld';
import { shopify } from './shopify';
import type { Adapter, Extracted } from './types';

/** Shopify by URL shape, else generic JSON-LD. */
export async function pickAdapter(u: URL): Promise<Adapter> {
  return shopify.matches(u) ? shopify : jsonld;
}

/**
 * Extracts via the picked adapter; a Shopify guess that fails (not blocked) falls back to JSON-LD.
 * @param currency Instance currency (`app_settings.currency`); offers in another currency are rejected.
 * @throws BlockedError, GoneError or Error from the adapter.
 */
export async function extract(u: URL, f: PoliteFetch, signal: AbortSignal, currency = 'USD'): Promise<Extracted> {
  const a = await pickAdapter(u);
  try {
    return await a.extract(u, f, signal, currency);
  } catch (err) {
    if (a.name !== 'shopify' || err instanceof BlockedError || signal.aborted) throw err;
    return jsonld.extract(u, f, signal, currency);
  }
}
