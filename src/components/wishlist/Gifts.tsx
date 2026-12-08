'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { CountPill, newLabel, useNewGifts } from '../NewGifts';
import { Calendar } from './Calendar';
import { GroupsHub } from './Groups';
import { Shopping } from './Shopping';
import { Wishlist } from './Wishlist';

export type GiftsView = 'calendar' | 'mine' | 'groups' | 'shopping';

// Same drawing rules as the sidebar icons (24-unit grid, stroke 1.75).
const TABS: { view: GiftsView; label: string; icon: ReactNode }[] = [
  { view: 'calendar', label: 'Calendar', icon: <><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></> },
  { view: 'mine', label: 'My wishlist', icon: <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /> },
  { view: 'groups', label: 'Groups', icon: <><circle cx="9" cy="9" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><circle cx="16.5" cy="9.5" r="2.5" /><path d="M16 14a4.5 4.5 0 0 1 4.5 5" /></> },
  { view: 'shopping', label: 'Shopping', icon: <><path d="M5.5 8h13l-1 12h-11z" /><path d="M9 8V6.5a3 3 0 0 1 6 0V8" /></> },
];

/**
 * The Gifts hub (v0.16): one page, four views picked by `?view=`. `group` preselects a group in Groups; `item` is scrolled
 * to and highlighted in My wishlist / Groups.
 */
export function Gifts({ view, group, item }: { view: GiftsView; group: string | null; item: string | null }) {
  const fresh = useNewGifts();
  return (
    <div className="stack">
      <h1 className="wl-title">Gifts</h1>
      <nav className="gifts-tabs" aria-label="Gifts views">
        {TABS.map((t) => (
          <Link
            key={t.view}
            prefetch={false}
            href={`/gifts?view=${t.view}`}
            aria-current={t.view === view ? 'page' : undefined}
            aria-label={t.view === 'groups' && fresh.total ? newLabel(t.label, fresh.total) : undefined}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
              {t.icon}
            </svg>
            {t.label}
            {t.view === 'groups' && <CountPill n={fresh.total} />}
          </Link>
        ))}
      </nav>
      {view === 'calendar' && <Calendar />}
      {view === 'mine' && <Wishlist jumpTo={item} />}
      {view === 'groups' && <GroupsHub initial={group} jumpTo={item} />}
      {view === 'shopping' && <Shopping />}
    </div>
  );
}
