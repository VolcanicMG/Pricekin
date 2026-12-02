'use client';
import Link from 'next/link';
import { Calendar } from './Calendar';
import { GroupsHub } from './Groups';
import { Shopping } from './Shopping';
import { Wishlist } from './Wishlist';

export type GiftsView = 'calendar' | 'mine' | 'groups' | 'shopping';

const TABS: { view: GiftsView; label: string }[] = [
  { view: 'calendar', label: 'Calendar' },
  { view: 'mine', label: 'My wishlist' },
  { view: 'groups', label: 'Groups' },
  { view: 'shopping', label: 'Shopping' },
];

/**
 * The Gifts hub (v0.16): one page, four views picked by `?view=`. `group` preselects a group in Groups; `item` is scrolled
 * to and highlighted in My wishlist / Groups. `compareReady` (web search on) offers "Compare stores" on linked items.
 */
export function Gifts({ view, group, item, compareReady = false }: { view: GiftsView; group: string | null; item: string | null; compareReady?: boolean }) {
  return (
    <div className="stack">
      <h1 className="wl-title">Gifts</h1>
      <nav className="gifts-tabs" aria-label="Gifts views">
        {TABS.map((t) => (
          <Link key={t.view} prefetch={false} href={`/gifts?view=${t.view}`} aria-current={t.view === view ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
      {view === 'calendar' && <Calendar />}
      {view === 'mine' && <Wishlist jumpTo={item} compareReady={compareReady} />}
      {view === 'groups' && <GroupsHub initial={group} jumpTo={item} />}
      {view === 'shopping' && <Shopping />}
    </div>
  );
}
