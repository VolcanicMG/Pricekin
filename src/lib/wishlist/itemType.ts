import { aiItemTypesEnabled, guessItemTypesForItems } from '@/lib/ai/itemTypes';
import { query, pool, type Db } from '@/lib/db';
import { oneOf } from '@/lib/http/validate';
import { enqueue } from '@/lib/notify/notify';
import { CATEGORIES } from '@/lib/search/categories';
import { parseQuery } from '@/lib/search/parse';
import type { ItemType, ItemTypeSource } from '@/lib/types';

export const ITEM_TYPES: readonly ItemType[] = [...CATEGORIES, 'other'];
/** Body validator for an item's `type`. */
export const itemType = () => oneOf(ITEM_TYPES as ItemType[]);

const isCategory = (c: string | null | undefined): c is ItemType => !!c && (CATEGORIES as readonly string[]).includes(c);

/** Rule guess from the title, reusing the search parser's category keywords (layer c). */
export function guessType(title: string): ItemType | null {
  const c = parseQuery(title).category;
  return isCategory(c) ? c : null;
}

type Resolved = { type: ItemType | null; source: ItemTypeSource | null };

/**
 * Layered item type (v0.16): (a) the owner's choice always wins, (b) the linked product's category,
 * (c) title keyword rules, (d) a prior AI guess is kept, else null ("Other").
 */
export function resolveType(i: { owner?: ItemType | null; productCategory?: string | null; title: string; ai?: ItemType | null }): Resolved {
  if (i.owner) return { type: i.owner, source: 'owner' };
  if (isCategory(i.productCategory)) return { type: i.productCategory, source: 'product' };
  const g = guessType(i.title);
  if (g) return { type: g, source: 'rules' };
  if (i.ai) return { type: i.ai, source: 'ai' };
  return { type: null, source: null };
}

/**
 * Re-resolves a stored item's type from its title + linked product, keeping an owner's choice and an AI guess
 * as their layers allow. Owner-only path: reads `items`/`products` only (A1).
 */
export async function refreshItemType(itemId: string, db: Db = pool): Promise<void> {
  const [r] = await query<{ title: string; type: ItemType | null; type_source: ItemTypeSource | null; category: string | null }>(
    `select i.title, i.type, i.type_source, p.category from items i left join products p on p.id = i.product_id where i.id = $1`,
    [itemId],
    db,
  );
  if (!r || r.type_source === 'owner') return;
  const next = resolveType({ title: r.title, productCategory: r.category, ai: r.type_source === 'ai' ? r.type : null });
  await query('update items set type = $2, type_source = $3 where id = $1', [itemId, next.type, next.source], db);
}

/**
 * Hook for the AI classifier: sets the type only while it is unset. Never overrides the owner, a product or a rule.
 * @returns true when the type was set.
 */
export async function setItemTypeIfUnset(itemId: string, type: ItemType, source: ItemTypeSource, db: Db = pool): Promise<boolean> {
  if (!ITEM_TYPES.includes(type)) return false;
  const rows = await query('update items set type = $2, type_source = $3 where id = $1 and type is null returning id', [itemId, type, source], db);
  return rows.length > 0;
}

export const AI_ITEM_TYPE_JOB = 'wishlist.ai_item_type';

/**
 * Queues the AI type guess (v0.17) for an item the other layers left untyped, only while the admin toggle
 * `ai_item_types` is on. The provider call happens in the worker, never in the request.
 */
export async function queueAiItemType(itemId: string, db: Db): Promise<void> {
  const [r] = await query<{ type: ItemType | null }>('select type from items where id = $1', [itemId], db);
  if (r && !r.type && (await aiItemTypesEnabled())) await enqueue(db, AI_ITEM_TYPE_JOB, { itemId });
}

/**
 * Worker side of `queueAiItemType`: classifies the title as the owner (their AI limits) and stores it with
 * `type_source = 'ai'` if the item is still untyped. 'other' is also the classifier's off/failed answer, so it's not stored.
 */
export async function runAiItemType(itemId: string): Promise<void> {
  const [it] = await query<{ owner_id: string; title: string }>(
    `select owner_id, title from items where id = $1 and status <> 'removed' and type is null`,
    [itemId],
  );
  if (!it) return;
  const [g] = await guessItemTypesForItems([{ id: itemId, title: it.title }], it.owner_id);
  if (g && g.type !== 'other') await setItemTypeIfUnset(itemId, g.type, 'ai');
}
