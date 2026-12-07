import { useEffect } from 'react';
import type { ItemManualPrice } from '@/lib/types';
import { ApiFailure, money, when } from '../api';

/** Date-only (`YYYY-MM-DD…`) in the viewer's locale, without the UTC-midnight off-by-one. */
export function day(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

/** Today as `YYYY-MM-DD` in local time. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Groups rows by key, keeping first-seen order. */
export function groupBy<T>(rows: T[], key: (r: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m];
}

export const isNotFound = (e: unknown) => e instanceof ApiFailure && e.status === 404;

export const A9_NOTE = "Grabs are hidden from the owner. They aren't hidden from whoever runs this server.";

/** v0.26: an owner's typed price, e.g. "≈ $45.00 at Craft fair (owner's estimate, Dec 6, 2026)". */
export const estimateText = (p: ItemManualPrice, whose = "owner's"): string =>
  `≈ ${money(p.cents)}${p.store ? ` at ${p.store}` : ''} (${whose} estimate, ${when(p.updatedAt)})`;

/** DOM id of an item's card or row, the target of `?item=` links. */
export const itemDomId = (id: string) => `item-${id}`;

/** Scrolls to and briefly highlights the `?item=` element once `ready` (its list has rendered). */
export function useJumpToItem(itemId: string | null, ready: boolean) {
  useEffect(() => {
    const el = itemId && ready ? document.getElementById(itemDomId(itemId)) : null;
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('wl-flash');
    const t = setTimeout(() => el.classList.remove('wl-flash'), 2500);
    return () => clearTimeout(t);
  }, [itemId, ready]);
}
