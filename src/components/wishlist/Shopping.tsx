'use client';
import type { MyGrab } from '@/lib/types';
import { money, useApi } from '../api';
import { Note } from '../forms';
import { Empty, ExtLink, Panel, Trunc } from '../ui';
import { day, groupBy } from './util';

/** Everything the viewer reserved, bought or chipped in on, soonest occasion first. */
export function Shopping() {
  const grabs = useApi<MyGrab[]>('/api/grabs?mine');
  const rows = [...(grabs.data ?? [])].sort((a, b) => (a.item.occasion?.onDate ?? '9999').localeCompare(b.item.occasion?.onDate ?? '9999'));
  return (
    <div className="stack">
      <h1>Shopping list</h1>
      <Note error={grabs.error} />
      {grabs.loading && !grabs.data && <p className="dim">Loading…</p>}
      {grabs.data?.length === 0 && <Empty>Nothing here yet. Reserve or chip in on something from a group.</Empty>}
      {groupBy(rows, (r) => r.item.occasion?.id ?? '').map(([key, list]) => {
        const o = list[0]!.item.occasion;
        return (
          <Panel key={key || 'none'} title={o ? `${o.name} · ${day(o.onDate)}` : 'No occasion'}>
            <ul className="list">
              {list.map(({ grab, item }) => (
                <li key={grab.id} className={`wl-item ${item.status === 'active' ? '' : 'wl-dim'}`}>
                  <div className="row-between">
                    <span className="grow">
                      <ExtLink url={item.url} className="trunc"><Trunc as="strong" text={item.title} /></ExtLink>
                      <Trunc className="small dim" text={`For ${item.owner.displayName}`} />
                    </span>
                    <span className="row" style={{ gap: 6 }}>
                      {item.status !== 'active' && <span className="badge">{item.status}</span>}
                      <span className="badge">{grab.state}</span>
                      {item.mode === 'group' && <span className="mono small">{money(grab.amountCents)}</span>}
                    </span>
                  </div>
                  {grab.note && <p className="small muted">{grab.note}</p>}
                </li>
              ))}
            </ul>
          </Panel>
        );
      })}
    </div>
  );
}
