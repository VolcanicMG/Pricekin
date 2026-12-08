'use client';
import { useEffect, useState } from 'react';
import type { NewGifts } from '@/lib/types';
import { api, getShared, NOTIFS_CHANGED } from './api';

/** Fired after a group is marked seen, so every badge refreshes at once. */
export const GROUPS_SEEN = 'pk-groups-seen';

const NONE: NewGifts = { total: 0, byGroup: {} };

/**
 * v0.32 new-gift counts for the Groups badges. Polls every 60 s while the tab is visible (in-flight requests are shared
 * between the sidebar, the Gifts tabs and the group picker) and refreshes when a group is opened or a notification lands.
 */
export function useNewGifts(): NewGifts {
  const [n, setN] = useState<NewGifts>(NONE);
  useEffect(() => {
    let live = true;
    const load = (fresh: boolean) => {
      if (document.visibilityState !== 'visible') return;
      (fresh ? api<NewGifts>('/api/groups/new') : getShared<NewGifts>('/api/groups/new')).then((x) => live && setN(x)).catch(() => {});
    };
    const refresh = () => load(true);
    load(false);
    const t = setInterval(() => load(false), 60_000);
    window.addEventListener(GROUPS_SEEN, refresh);
    window.addEventListener(NOTIFS_CHANGED, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener(GROUPS_SEEN, refresh);
      window.removeEventListener(NOTIFS_CHANGED, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return n;
}

/** Small count pill ("3", "99+"); nothing at 0. Visual only: put the count in the owning control's label (`newLabel`). */
export function CountPill({ n }: { n: number }) {
  if (n <= 0) return null;
  return <span className="count-pill" aria-hidden>{n > 99 ? '99+' : n}</span>;
}

/** "Groups, 3 new" for an accessible name; the plain label at 0. */
export const newLabel = (label: string, n: number) => (n > 0 ? `${label}, ${n} new` : label);

/** Tells the server this group was opened, then refreshes the badges. */
export function markGroupSeen(groupId: string): void {
  void api(`/api/groups/${encodeURIComponent(groupId)}/seen`, { method: 'POST' })
    .then(() => window.dispatchEvent(new Event(GROUPS_SEEN)))
    .catch(() => {});
}
