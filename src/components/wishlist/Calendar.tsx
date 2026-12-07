'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { BirthdayEntry, CalendarEntry, Group, ItemType } from '@/lib/types';
import { money, toCents, useApi } from '../api';
import { Note } from '../forms';
import { Empty, Loading, Panel, Trunc } from '../ui';
import { CellMarks, MarkLines, marksBetween, type DayMarks } from './CalendarMarks';
import { filterEntries, monthGrid, ymd } from './giftsLogic';
import { TypeOptions } from './ItemTypeField';
import { day } from './util';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const KIND: Record<CalendarEntry['kind'], string> = { for_date: 'For', buy_by: 'Buy by', archive: 'Moves to Past', sale_season: 'Sale season', price_hit: 'Target hit' };

/** One line describing an entry (owner's own items say nothing about grabs or groups, A1). */
function describe(e: CalendarEntry): string {
  switch (e.kind) {
    case 'for_date': return `${e.title} · for ${e.occasion}${e.mine ? ' · your item' : e.owner ? ` · ${e.owner.displayName}` : ''}`;
    case 'buy_by': return `Buy ${e.title}${e.owner ? ` for ${e.owner.displayName}` : ''}`;
    case 'archive': return `${e.occasion}: its items move to Past${e.owner ? ` (${e.owner.displayName})` : ''}`;
    case 'sale_season': return `${e.title}: ${e.note}`;
    case 'price_hit': return `${e.title} hit your target: ${money(e.priceCents)}`;
  }
}

/** Where an item entry opens: your own list, or the group it's shared in (the filtered group when it applies). Null for entries with no item. */
function entryHref(e: CalendarEntry, groupId: string | null): string | null {
  if (!e.itemId) return null;
  const item = encodeURIComponent(e.itemId);
  if (e.mine) return `/gifts?view=mine&item=${item}`;
  const g = groupId && e.groupIds.includes(groupId) ? groupId : e.groupIds[0];
  return `/gifts?view=groups${g ? `&group=${encodeURIComponent(g)}` : ''}&item=${item}`;
}

/** Gifts calendar: a month grid on wide screens, an agenda list on phones; a day opens its entries in a dialog. */
export function Calendar() {
  const now = new Date();
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [type, setType] = useState<ItemType | 'none' | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [budget, setBudget] = useState({ min: '', max: '' });
  const [open, setOpen] = useState<string | null>(null);
  const grid = monthGrid(ym.y, ym.m);
  const cal = useApi<CalendarEntry[]>(`/api/gifts/calendar?from=${grid[0]}&to=${grid[41]}`);
  const groups = useApi<Group[]>('/api/groups');
  const birthdays = useApi<BirthdayEntry[]>('/api/birthdays');
  const marks = marksBetween(grid[0]!, grid[41]!, birthdays.data ?? []);
  const entries = filterEntries(cal.data ?? [], {
    type,
    groupId,
    budget: { minCents: budget.min ? toCents(budget.min) : null, maxCents: budget.max ? toCents(budget.max) : null },
  });
  const byDay = new Map<string, CalendarEntry[]>();
  for (const e of entries) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
  const today = ymd(now);
  const monthKey = `${ym.y}-${String(ym.m + 1).padStart(2, '0')}`;
  const title = new Date(ym.y, ym.m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const shift = (d: number) => setYm(({ y, m }) => ({ y: m + d < 0 ? y - 1 : m + d > 11 ? y + 1 : y, m: (m + d + 12) % 12 }));
  const agenda = [...new Set([...byDay.keys(), ...marks.keys()])].filter((d) => d.startsWith(monthKey)).sort();

  return (
    <div className="stack">
      <Panel title="Filters">
        <div className="row cal-filters">
          <div className="field">
            <label className="label" htmlFor="cal-type">Item type</label>
            <select id="cal-type" className="select" value={type ?? ''} onChange={(e) => setType((e.target.value || null) as ItemType | 'none' | null)}>
              <option value="">All types</option>
              <option value="none">Other / untyped</option>
              <TypeOptions />
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="cal-group">Group</label>
            <select id="cal-group" className="select" value={groupId ?? ''} onChange={(e) => setGroupId(e.target.value || null)}>
              <option value="">All groups</option>
              {groups.data?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="cal-min">Budget from</label>
            <input id="cal-min" className="input mono" inputMode="decimal" placeholder="0" value={budget.min} onChange={(e) => setBudget({ ...budget, min: e.target.value })} />
          </div>
          <div className="field">
            <label className="label" htmlFor="cal-max">Budget to</label>
            <input id="cal-max" className="input mono" inputMode="decimal" placeholder="Any" value={budget.max} onChange={(e) => setBudget({ ...budget, max: e.target.value })} />
          </div>
        </div>
        {groupId && <p className="small dim">Your own items show only under All groups.</p>}
      </Panel>

      <Panel
        title={title}
        focal
        actions={
          <span className="row cal-nav">
            <button type="button" className="btn btn-sm" aria-label="Previous month" onClick={() => shift(-1)}>‹</button>
            <button type="button" className="btn btn-sm" onClick={() => setYm({ y: now.getFullYear(), m: now.getMonth() })}>Today</button>
            <button type="button" className="btn btn-sm" aria-label="Next month" onClick={() => shift(1)}>›</button>
          </span>
        }
      >
        <Note error={cal.error} />
        {cal.loading && !cal.data && <Loading />}
        <div className="cal-grid" role="grid" aria-label={title}>
          <div role="row" className="cal-row">
            {WEEKDAYS.map((w) => <div role="columnheader" key={w} className="cal-wd">{w}</div>)}
          </div>
          {[0, 1, 2, 3, 4, 5].map((w) => (
            <div role="row" className="cal-row" key={w}>
              {grid.slice(w * 7, w * 7 + 7).map((d) => {
                const list = byDay.get(d) ?? [];
                const out = !d.startsWith(monthKey);
                return (
                  <div role="gridcell" key={d} className={`cal-cell ${out ? 'cal-out' : ''} ${d === today ? 'cal-today' : ''}`}>
                    <div className="cal-head">
                      <button type="button" className="cal-day" onClick={() => setOpen(d)} aria-label={`${day(d)}: ${list.length ? `${list.length} ${list.length === 1 ? 'entry' : 'entries'}` : 'nothing'}`}>
                        <span className="mono">{Number(d.slice(8))}</span>
                      </button>
                      <CellMarks marks={marks.get(d)} />
                    </div>
                    {list.slice(0, 2).map((e, i) => {
                      const href = entryHref(e, groupId);
                      const cls = `cal-chip cal-k-${e.kind}${e.taken ? ' cal-taken' : ''}`;
                      return href
                        ? (
                          <Link key={i} prefetch={false} href={href} className={`trunc ${cls}`} title={`${describe(e)}${e.taken ? ' (taken)' : ''}`}>
                            <span className="cal-chip-text">{describe(e)}</span>{e.taken && <span className="sr-only"> (taken)</span>}
                          </Link>
                        )
                        : <Trunc key={i} text={describe(e)} className={cls} />;
                    })}
                    {list.length > 2 && <span className="cal-more small dim">+{list.length - 2} more</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cal-agenda">
          {cal.data && agenda.length === 0 && <Empty>Nothing this month.</Empty>}
          <ul className="list">
            {agenda.map((d) => (
              <li key={d} className="stack-sm">
                <button type="button" className="pk-linkbtn cal-agenda-day" onClick={() => setOpen(d)}>{day(d)}</button>
                <MarkLines marks={marks.get(d)} />
                <EntryList entries={byDay.get(d) ?? []} groupId={groupId} />
              </li>
            ))}
          </ul>
        </div>
      </Panel>
      {open && <DayDialog date={open} entries={byDay.get(open) ?? []} marks={marks.get(open)} groupId={groupId} onClose={() => setOpen(null)} />}
    </div>
  );
}

function EntryList({ entries, groupId }: { entries: CalendarEntry[]; groupId: string | null }) {
  return (
    <ul className="cal-entries">
      {entries.map((e, i) => {
        const href = entryHref(e, groupId);
        return (
        <li key={i} className={`cal-entry cal-k-${e.kind}${e.taken ? ' cal-taken' : ''}`}>
          <span className="cal-kind">{KIND[e.kind]}</span>
          {href ? <Link prefetch={false} href={href} className="grow cal-text cal-open">{describe(e)}</Link> : <span className="grow cal-text">{describe(e)}</span>}
          {e.taken && <span className="cal-state">Taken</span>}
          {e.priceCents !== null && e.kind !== 'price_hit' && <span className="mono small">{money(e.priceCents)}</span>}
          {e.kind === 'buy_by' && <Link prefetch={false} href="/gifts?view=shopping" className="small">Shopping</Link>}
          {e.productId && e.kind !== 'buy_by' && <Link prefetch={false} href={`/products/${encodeURIComponent(e.productId)}`} className="small">Price history</Link>}
        </li>
        );
      })}
    </ul>
  );
}

/** One day's entries in a modal dialog (Esc or Close returns focus to the day button). */
function DayDialog({ date, entries, marks, groupId, onClose }: { date: string; entries: CalendarEntry[]; marks: DayMarks | undefined; groupId: string | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} className="cal-dialog" aria-labelledby="cal-day-title" onClose={onClose}>
      <div className="stack-sm">
        <h2 id="cal-day-title" className="wl-title">{day(date)}</h2>
        <MarkLines marks={marks} />
        {entries.length ? <EntryList entries={entries} groupId={groupId} /> : !marks && <p className="muted">Nothing on this day.</p>}
        <button type="button" className="btn btn-sm wl-self-start" onClick={() => ref.current?.close()}>Close</button>
      </div>
    </dialog>
  );
}
