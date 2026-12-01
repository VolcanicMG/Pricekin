import 'server-only';
import { AgentFailed, productCard, runAgent } from '@/lib/ai/agent';
import type { AiCard } from '@/lib/ai/cards';
import { getAiConfig } from '@/lib/ai/config';
import { searchWith } from '@/lib/search/search';
import { webSearch, webSearchOn, type WebSearchResult } from '@/lib/search/web';
import { notFound } from './common';
import { ownerItem } from './items';

/**
 * v0.18 "Find a store link" response. Only cards with a store link are returned: picking one sets the item's URL.
 * `webReady` (v0.21): web product search is available (`POST …/store-links/web`).
 */
export type StoreLinks = { cards: AiCard[]; aiReady: boolean; aiNote: string | null; webReady: boolean };

const CATALOG_MAX = 6;
export const STORE_LINKS_AI_NOTE = "AI couldn't find a checked store page, so these are catalog matches.";

/** The owner's active item's title, or 404 for anyone else (H9; members included). Writes nothing. */
async function titleOf(userId: string, itemId: string): Promise<string> {
  const item = await ownerItem(userId, itemId);
  if (!item || item.status !== 'active') throw notFound();
  return item.title.slice(0, 200);
}

/** Catalog products matching `q` as `userId` sees them (A7), as cards with a vouched store link. */
async function catalogCards(q: string, userId: string): Promise<AiCard[]> {
  const { results } = await searchWith({ q, limit: CATALOG_MAX }, userId, {});
  const cards = await Promise.all(results.map((r) => productCard(r.productId, userId, null)));
  return cards.filter((c): c is AiCard => !!c?.storeUrl);
}

/**
 * Store-link suggestions for one of the owner's items from our catalog (rule parser, caller's A7 visibility).
 * @throws HttpError not_found unless `userId` owns the active item.
 */
export async function findStoreLinks(userId: string, itemId: string): Promise<StoreLinks> {
  const q = await titleOf(userId, itemId);
  const cfg = await getAiConfig();
  return { cards: await catalogCards(q, userId), aiReady: !!(cfg.provider && cfg.model), aiNote: null, webReady: await webSearchOn() };
}

/**
 * v0.21: web product search on the owner's item title (no AI). Only that title leaves the box. Writes nothing: the
 * owner picks a result, which is a normal `PATCH /api/items/:id {url}`.
 * @throws HttpError not_found unless `userId` owns the active item (or web search is off).
 */
export async function findStoreLinksWeb(userId: string, itemId: string, signal?: AbortSignal): Promise<WebSearchResult> {
  return webSearch(await titleOf(userId, itemId), userId, signal);
}

/**
 * The same, plus the v0.17 AI agent on the item's title (its budgets, verified-only cards). The agent failing closed
 * leaves the catalog cards and a note. Only cards with a store link survive.
 * @throws HttpError not_found unless `userId` owns the active item.
 */
export async function findStoreLinksWithAi(userId: string, itemId: string): Promise<StoreLinks> {
  const q = await titleOf(userId, itemId);
  const catalog = await catalogCards(q, userId);
  try {
    const seen = new Set(catalog.map((c) => c.storeUrl));
    const ai = (await runAgent(q, userId)).filter((c) => c.storeUrl && !seen.has(c.storeUrl));
    if (!ai.length) throw new AgentFailed('empty');
    return { cards: [...ai, ...catalog], aiReady: true, aiNote: null, webReady: await webSearchOn() };
  } catch (err) {
    console.warn(`ai: store-link agent fell back (${err instanceof AgentFailed ? err.reason : 'error'})`);
    const cfg = await getAiConfig();
    return { cards: catalog, aiReady: !!(cfg.provider && cfg.model), aiNote: STORE_LINKS_AI_NOTE, webReady: await webSearchOn() };
  }
}
