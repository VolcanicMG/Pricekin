'use client';
import { useState } from 'react';
import type { Notification as Notif, Occasion, OwnerItem } from '@/lib/types';
import { api, useApi } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, Panel, Trunc } from '../ui';
import { day, today } from './util';

type PastNotif = Extract<Notif, { kind: 'occasion_past' }>;

export function Occasions() {
  const occ = useApi<Occasion[]>('/api/occasions');
  const notifs = useApi<Notif[]>('/api/notifications');
  const items = useApi<OwnerItem[]>('/api/items?owner=me');
  const t = today();
  const all = [...(occ.data ?? [])].sort((a, b) => a.onDate.localeCompare(b.onDate));
  const isPast = (o: Occasion) => o.recurs !== 'yearly' && o.onDate.slice(0, 10) < t;
  const prompts = (notifs.data ?? []).filter((n): n is PastNotif => n.kind === 'occasion_past' && !n.readAt);
  const reload = () => void occ.reload();

  return (
    <div className="stack">
      <h1>Occasions</h1>
      {prompts.map((n) => (
        <RelistPrompt key={n.id} n={n} items={items.data ?? []} onDone={() => { void notifs.reload(); void items.reload(); }} />
      ))}
      <div className="grid-2">
        <div className="stack">
          <Panel title="Upcoming">
            <Note error={occ.error} />
            {occ.loading && !occ.data && <p className="dim">Loading…</p>}
            {occ.data && all.filter((o) => !isPast(o)).length === 0 && <Empty>No upcoming occasions.</Empty>}
            <ul className="list">
              {all.filter((o) => !isPast(o)).map((o) => <li key={o.id}><OccasionRow o={o} onChange={reload} /></li>)}
            </ul>
          </Panel>
          {all.some(isPast) && (
            <details className="panel">
              <summary><h2 className="label wl-inline">Past · {all.filter(isPast).length}</h2></summary>
              <ul className="list">
                {all.filter(isPast).map((o) => <li key={o.id}><OccasionRow o={o} onChange={reload} /></li>)}
              </ul>
            </details>
          )}
        </div>
        <Panel title="Add an occasion" focal>
          <OccasionForm onSaved={reload} />
        </Panel>
      </div>
    </div>
  );
}

function OccasionRow({ o, onChange }: { o: Occasion; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const { run, busy, error, dialog } = useAction();
  if (editing) return <OccasionForm o={o} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); onChange(); }} />;
  return (
    <div className="row-between">
      <span className="grow">
        <Trunc as="strong" text={o.name} />
        <span className="row small" style={{ gap: 8 }}>
          <span className="mono muted">{day(o.onDate)}</span>
          {o.recurs === 'yearly' && <span className="badge">Yearly</span>}
        </span>
      </span>
      <span className="row" style={{ gap: 6 }}>
        <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>Edit</button>
        <ConfirmButton confirm="Delete" disabled={busy} onConfirm={() => void run(() => api(`/api/occasions/${encodeURIComponent(o.id)}`, { method: 'DELETE' })).then((ok) => ok && onChange())}>
          Delete
        </ConfirmButton>
      </span>
      <Note error={error} />
      {dialog}
    </div>
  );
}

function OccasionForm({ o, onSaved, onCancel }: { o?: Occasion; onSaved: () => void; onCancel?: () => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  const p = o?.id ?? 'new';
  return (
    <form
      className="stack-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const body = { name: String(f.get('name') ?? '').trim(), onDate: String(f.get('onDate')), recurs: f.get('yearly') ? 'yearly' : null };
        const done = await run(() => api(o ? `/api/occasions/${encodeURIComponent(o.id)}` : '/api/occasions', { method: o ? 'PATCH' : 'POST', body }), o ? null : 'Added.');
        if (!done) return;
        if (!o) form.reset();
        onSaved();
      }}
    >
      <Field id={`${p}-oname`} label="Name" name="name" required maxLength={120} defaultValue={o?.name} />
      <Field id={`${p}-odate`} label="Date" name="onDate" type="date" required defaultValue={o?.onDate.slice(0, 10)} className="input mono" />
      <label className="check"><input type="checkbox" name="yearly" defaultChecked={o?.recurs === 'yearly'} /> Repeats every year</label>
      <span className="hint">The day after, items on it move to Past and you&apos;re asked which to re-list.</span>
      <Note error={error} ok={ok} />
      <div className="row">
        <button className={o ? 'btn btn-sm' : 'btn btn-primary'} disabled={busy}>{o ? 'Save' : 'Add occasion'}</button>
        {onCancel && <button type="button" className="btn btn-sm" onClick={onCancel}>Cancel</button>}
      </div>
      {dialog}
    </form>
  );
}

/** A6: "re-list any of these?" Re-listing clones each item into a fresh row. */
function RelistPrompt({ n, items, onDone }: { n: PastNotif; items: OwnerItem[]; onDone: () => void }) {
  const candidates = items.filter((i) => i.status === 'past' && n.payload.itemIds.includes(i.id));
  const [skip, setSkip] = useState<string[]>([]);
  const { run, busy, error, dialog } = useAction();
  const finish = (ids: string[]) =>
    void run(async () => {
      for (const id of ids) await api(`/api/items/${encodeURIComponent(id)}/relist`, { method: 'POST' });
      await api('/api/notifications/read', { method: 'POST', body: { ids: [n.id] } });
    }).then((ok) => ok && onDone());
  if (candidates.length === 0) return null;
  const chosen = candidates.filter((i) => !skip.includes(i.id)).map((i) => i.id);
  return (
    <Panel title={`${n.payload.name} has passed`}>
      <div className="stack-sm wl-checks">
        <p className="small muted">Re-list any of these for next time?</p>
        {candidates.map((i) => (
          <label key={i.id} className="check">
            <input type="checkbox" checked={!skip.includes(i.id)} onChange={(e) => setSkip(e.target.checked ? skip.filter((x) => x !== i.id) : [...skip, i.id])} />
            <Trunc text={i.title} />
          </label>
        ))}
        <Note error={error} />
        <div className="row">
          <button type="button" className="btn btn-sm" disabled={busy || chosen.length === 0} onClick={() => finish(chosen)}>Re-list {chosen.length}</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => finish([])}>Not now</button>
        </div>
        {dialog}
      </div>
    </Panel>
  );
}
