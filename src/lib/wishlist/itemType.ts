import { query, pool, type Db } from '@/lib/db';
import { oneOf } from '@/lib/http/validate';
import type { ItemType, ItemTypeSource } from '@/lib/types';
import { CATEGORIES, guessCategory } from './categories';

export const ITEM_TYPES: readonly ItemType[] = [...CATEGORIES, 'other'];
/** Body validator for an item's `type`. */
export const itemType = () => oneOf(ITEM_TYPES as ItemType[]);

const isCategory = (c: string | null | undefined): c is ItemType => !!c && (CATEGORIES as readonly string[]).includes(c);

/** Rule guess from the title's category keywords (layer c). */
export function guessType(title: string): ItemType | null {
  return guessCategory(title) ?? null;
}

type Resolved = { type: ItemType | null; source: ItemTypeSource | null };

/**
 * Layered item type (v0.16; v0.28 drops the AI layer): (a) the owner's choice always wins, (b) the linked product's
 * category, (c) title keyword rules, else null ("Other").
 */
export function resolveType(i: { owner?: ItemType | null; productCategory?: string | null; title: string }): Resolved {
  if (i.owner) return { type: i.owner, source: 'owner' };
  if (isCategory(i.productCategory)) return { type: i.productCategory, source: 'product' };
  const g = guessType(i.title);
  if (g) return { type: g, source: 'rules' };
  return { type: null, source: null };
}

/**
 * Re-resolves a stored item's type from its title + linked product, keeping an owner's choice.
 * Owner-only path: reads `items`/`products` only (A1).
 */
export async function refreshItemType(itemId: string, db: Db = pool): Promise<void> {
  const [r] = await query<{ title: string; type: ItemType | null; type_source: ItemTypeSource | null; category: string | null }>(
    `select i.title, i.type, i.type_source, p.category from items i left join products p on p.id = i.product_id where i.id = $1`,
    [itemId],
    db,
  );
  if (!r || r.type_source === 'owner') return;
  const next = resolveType({ title: r.title, productCategory: r.category });
  await query('update items set type = $2, type_source = $3 where id = $1', [itemId, next.type, next.source], db);
}
