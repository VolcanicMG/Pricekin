import { CATEGORIES } from '@/lib/wishlist/categories';
import type { ItemType, ItemTypeSource } from '@/lib/types';

const SPECIAL: Partial<Record<ItemType, string>> = { tv: 'TVs', other: 'Other' };

/** Display name for an item type; null reads as "Other". */
export const typeLabel = (t: ItemType | null): string => (t ? (SPECIAL[t] ?? t[0]!.toUpperCase() + t.slice(1)) : 'Other');

/** `<option>`s for every item type (CATEGORIES + other). */
export function TypeOptions() {
  return (
    <>
      {[...CATEGORIES, 'other' as const].map((c) => <option key={c} value={c}>{typeLabel(c)}</option>)}
    </>
  );
}

/** Type chip: "Kitchen · guessed" unless the owner chose it. */
export function TypeChip({ type, source }: { type: ItemType | null; source: ItemTypeSource | null }) {
  return (
    <span className="badge" title={source && source !== 'owner' ? `Guessed from the ${source === 'product' ? 'linked product' : source === 'rules' ? 'title' : 'AI'}` : undefined}>
      {typeLabel(type)}{source && source !== 'owner' ? ' · guessed' : ''}
    </span>
  );
}
