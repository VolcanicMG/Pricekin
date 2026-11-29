'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { Group, ItemMode, Occasion, OwnerItem, OwnerRevealView } from '@/lib/types';
import { api, ApiFailure, money, toCents, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, ExtLink, Panel, Trunc } from '../ui';
import { day, groupBy } from './util';

type Ctx = { occ: Occasion[]; grp: Group[] };

/**
 * Owner's wishlist. A1: renders item fields only. Nothing here may hint at grab state,
 * so every item looks and behaves the same whether 0, 1 or N people grabbed it.
 */
export function Wishlist() {
  const items = useApi<OwnerItem[]>('/api/items?owner=me');
  const occasions = useApi<Occasion[]>('/api/occasions');
  const groups = useApi<Group[]>('/api/groups');
  const ctx: Ctx = { occ: occasions.data ?? [], grp: groups.data ?? [] };
  const occOf = (id: string | null) => ctx.occ.find((o) => o.id === id);
  const all = (items.data ?? []).filter((i) => i.status !== 'removed');
  const active = all.filter((i) => i.status === 'active').sort((a, b) => (occOf(a.occasionId)?.onDate ?? '9999').localeCompare(occOf(b.occasionId)?.onDate ?? '9999'));
  const past = all.filter((i) => i.status === 'past');
  const reload = () => void items.reload();

  return (
    <div className="stack">
      <h1>Wishlist</h1>
      <div className="grid-2">
        <div className="stack">
          <Note error={items.error} />
          {items.loading && !items.data && <p className="dim">Loading…</p>}
          {items.data && active.length === 0 && <Empty>Nothing on your list yet. Add the first thing you&apos;d like.</Empty>}
          {groupBy(active, (i) => i.occasionId ?? '').map(([occId, rows]) => {
            const o = occOf(occId || null);
            return (
              <Panel key={occId || 'none'} title={o ? `${o.name} · ${day(o.onDate)}` : 'No occasion'}>
                <ul className="list">
                  {rows.map((i) => <li key={i.id}><OwnerItemRow item={i} ctx={ctx} onChange={reload} /></li>)}
                </ul>
              </Panel>
            );
          })}
          {past.length > 0 && (
            <details className="panel">
              <summary><h2 className="label wl-inline">Past · {past.length}</h2></summary>
              <ul className="list">
                {past.map((i) => <li key={i.id}><OwnerItemRow item={i} ctx={ctx} onChange={reload} /></li>)}
              </ul>
            </details>
          )}
        </div>
        <Panel title="Add an item" focal>
          <ItemForm ctx={ctx} onSaved={reload} />
        </Panel>
      </div>
    </div>
  );
}

function OwnerItemRow({ item, ctx, onChange }: { item: OwnerItem; ctx: Ctx; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [cleaned, setCleaned] = useState(false);
  const { run, busy, error, dialog } = useAction();
  const shared = ctx.grp.filter((g) => item.groupIds.includes(g.id));
  if (editing) {
    return (
      <ItemForm
        item={item}
        ctx={ctx}
        onCancel={() => setEditing(false)}
        onSaved={(saved) => {
          setCleaned(!!saved.cleanedAffiliateTag);
          setEditing(false);
          onChange();
        }}
      />
    );
  }
  return (
    <article className="wl-item" aria-label={item.title}>
      <div className="row-between">
        <Trunc as="h3" text={item.title} className="grow wl-title" />
        <span className="row" style={{ gap: 6 }}>
          <span className="badge">{item.mode === 'group' ? 'Group gift' : 'Solo'}</span>
          {item.groupIds.length === 0 && <span className="badge">Private draft</span>}
        </span>
      </div>
      <p className="small muted wl-meta">
        <span className="mono">Priority {item.priority}/5</span>
        {item.mode === 'group' && item.targetCents !== null && <span> · Target <span className="mono">{money(item.targetCents)}</span></span>}
        {shared.length > 0 && <span> · Shared to {shared.map((g) => g.name).join(', ')}</span>}
      </p>
      {item.notes && <p className="small muted">{item.notes}</p>}
      {cleaned && <p role="status" className="note small">Link cleaned: tracking or affiliate parameters removed.</p>}
      <div className="row small">
        {item.url && <ExtLink url={item.url}>Store link ↗</ExtLink>}
        {item.productId && <Link prefetch={false} href={`/products/${encodeURIComponent(item.productId)}`}>Price history</Link>}
      </div>
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>Edit</button>
        <ConfirmButton confirm="Remove item" disabled={busy} onConfirm={() => void run(() => api(`/api/items/${item.id}`, { method: 'DELETE' })).then((ok) => ok && onChange())}>
          Remove
        </ConfirmButton>
      </div>
      <Note error={error} />
      {dialog}
      <RevealBox itemId={item.id} />
    </article>
  );
}

/** A2: identical rendering whatever the grabber count. Never says nobody grabbed it. */
function RevealBox({ itemId }: { itemId: string }) {
  const [open, setOpen] = useState(false);
  const reveal = useApi<OwnerRevealView | null>(open ? `/api/items/${itemId}/reveal` : null);
  const { run, busy, error, dialog } = useAction();
  const limited = error instanceof ApiFailure && (error.code === 'rate_limited' || error.code === 'conflict');
  if (!open) {
    return <button type="button" className="btn btn-sm wl-self-start" onClick={() => setOpen(true)}>Who got this?</button>;
  }
  const view = reveal.data;
  return (
    <div className="wl-reveal stack-sm small">
      <Note error={reveal.error} />
      {view === undefined && !reveal.error && <p className="dim">Loading…</p>}
      {view === null && <p className="muted">Ask whoever got this to share their name. Each person decides; you only see the names of people who say yes.</p>}
      {view && (
        <>
          <p className="dim">Asked {when(view.createdAt)}</p>
          <p>{view.accepted.length ? `Revealed by: ${view.accepted.map((a) => a.displayName).join(', ')}` : 'No answers yet'}</p>
        </>
      )}
      {view !== undefined && (
        <button
          type="button"
          className="btn btn-sm wl-self-start"
          disabled={busy}
          onClick={() => void run(async () => reveal.setData(await api<OwnerRevealView>(`/api/items/${itemId}/reveal`, { method: 'POST' })))}
        >
          {view ? 'Ask again' : 'Ask who got this'}
        </button>
      )}
      {limited ? <p role="status" className="note">You can ask once every 30 days per item. Answers show up here as they come in.</p> : <Note error={error} />}
      {dialog}
    </div>
  );
}

/** Add (no `item`) or edit form. `mode` is set at create only (A3: immutable). */
function ItemForm({ item, ctx, onSaved, onCancel }: { item?: OwnerItem; ctx: Ctx; onSaved: (saved: OwnerItem) => void; onCancel?: () => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  const [mode, setMode] = useState<ItemMode>(item?.mode ?? 'solo');
  const [picked, setPicked] = useState<string[]>(item?.groupIds ?? []);
  const [cleaned, setCleaned] = useState(false);
  const p = item?.id ?? 'new';

  return (
    <form
      className="stack-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const str = (k: string) => String(f.get(k) ?? '').trim();
        const body = {
          title: str('title'),
          url: str('url') || null,
          notes: str('notes'),
          priority: Number(str('priority')),
          occasionId: str('occasionId') || null,
          targetCents: mode === 'group' ? toCents(str('target')) : null,
          groupIds: picked,
          ...(item ? {} : { mode }),
        };
        let saved: OwnerItem | undefined;
        const done = await run(async () => {
          saved = await api<OwnerItem>(item ? `/api/items/${item.id}` : '/api/items', { method: item ? 'PATCH' : 'POST', body });
        }, item ? null : 'Added.');
        if (!done || !saved) return;
        if (!item) {
          setCleaned(!!saved.cleanedAffiliateTag);
          form.reset();
          setPicked([]);
          setMode('solo');
        }
        onSaved(saved);
      }}
    >
      <Field id={`${p}-title`} label="Title" name="title" required maxLength={300} defaultValue={item?.title} />
      <Field id={`${p}-url`} label="Link (optional)" name="url" type="url" inputMode="url" placeholder="https://" defaultValue={item?.url ?? ''} hint="Affiliate and tracking tags are stripped." />
      <div className="field">
        <label className="label" htmlFor={`${p}-notes`}>Notes</label>
        <textarea id={`${p}-notes`} className="textarea" name="notes" maxLength={2000} defaultValue={item?.notes} placeholder="Size, colour, anything that helps" />
      </div>
      <div className="row wl-pair">
        <div className="field grow">
          <label className="label" htmlFor={`${p}-priority`}>Priority</label>
          <select id={`${p}-priority`} className="select" name="priority" defaultValue={item?.priority ?? 3}>
            {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n}{n === 5 ? ' · most wanted' : n === 1 ? ' · nice to have' : ''}</option>)}
          </select>
        </div>
        <div className="field grow">
          <label className="label" htmlFor={`${p}-occ`}>Occasion</label>
          <select id={`${p}-occ`} className="select" name="occasionId" defaultValue={item?.occasionId ?? ''}>
            <option value="">No occasion</option>
            {ctx.occ.map((o) => <option key={o.id} value={o.id}>{o.name} · {day(o.onDate)}</option>)}
          </select>
        </div>
      </div>
      {item ? (
        <p className="small dim">{item.mode === 'group' ? 'Group gift' : 'Solo gift'} · mode can&apos;t be changed after creating an item.</p>
      ) : (
        <fieldset className="wl-fieldset stack-sm">
          <legend className="label">Gift type</legend>
          <label className="check"><input type="radio" name="mode" checked={mode === 'solo'} onChange={() => setMode('solo')} /> Solo: one person gets it</label>
          <label className="check"><input type="radio" name="mode" checked={mode === 'group'} onChange={() => setMode('group')} /> Group: people chip in together</label>
          <span className="hint">Can&apos;t be changed after the item is created.</span>
        </fieldset>
      )}
      {mode === 'group' && (
        <Field id={`${p}-target`} label="Group target (optional)" name="target" type="number" min="0" step="0.01" inputMode="decimal" defaultValue={item?.targetCents != null ? (item.targetCents / 100).toFixed(2) : ''} className="input mono" />
      )}
      <fieldset className="wl-fieldset stack-sm wl-checks">
        <legend className="label">Share to groups</legend>
        {ctx.grp.length === 0 && <span className="hint">You&apos;re not in any groups yet. <Link prefetch={false} href="/groups">Create or join one</Link>.</span>}
        {ctx.grp.map((g) => (
          <label key={g.id} className="check">
            <input type="checkbox" checked={picked.includes(g.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, g.id] : picked.filter((x) => x !== g.id))} />
            <Trunc text={g.name} />
          </label>
        ))}
        {picked.length === 0 && <span className="row small"><span className="badge">Private draft</span><span className="dim">Only you can see it until you share it.</span></span>}
      </fieldset>
      {cleaned && <p role="status" className="note small">Link cleaned: tracking or affiliate parameters removed.</p>}
      <Note error={error} ok={ok} />
      <div className="row">
        <button className={item ? 'btn btn-sm' : 'btn btn-primary'} disabled={busy}>{item ? 'Save' : 'Add item'}</button>
        {onCancel && <button type="button" className="btn btn-sm" onClick={onCancel}>Cancel</button>}
      </div>
      {dialog}
    </form>
  );
}
