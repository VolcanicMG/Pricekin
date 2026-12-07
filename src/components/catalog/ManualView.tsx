'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ManualEntry, ManualEntryPage } from '@/lib/types';
import { ago, api, ApiFailure, money, toCents, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, ExtLink, Panel, Status, Trunc } from '../ui';
import { PriceChart } from './PriceChart';
import { DealPanel } from './ProductView';

/** `YYYY-MM-DDTHH:mm` in local time, for `<input type="datetime-local">`. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

const badAmount = (what: string) => new ApiFailure('bad_request', `Enter ${what} like 249.99.`, 400);

/** v0.26 manual entry page: the user's own prices, deal stats over them, target, details. Private to its owner. */
export function ManualView({ id }: { id: string }) {
  const page = useApi<ManualEntryPage>(`/api/manual/${encodeURIComponent(id)}`);
  const { data: e, error, loading, reload } = page;

  if (loading && !e) return <div><p className="dim label" role="status">Loading…</p></div>;
  if (error instanceof ApiFailure && error.code === 'not_found') return <div><h1>Not found</h1><Empty>This entry doesn&apos;t exist or isn&apos;t yours.</Empty></div>;
  if (error || !e) return <div><h1>Manual entry</h1><Note error={error} /></div>;

  const store = e.store || 'Manual';
  return (
    <div className="stack">
      <header className="stack-sm product-head" style={{ gap: 4 }}>
        <h1 className="product-title">{e.title}</h1>
        <p className="row small" style={{ margin: 0, gap: 8, minWidth: 0 }}>
          <span className="badge">Manual</span>
          <ExtLink url={e.url} className="trunc muted" title={store}>{store}</ExtLink>
          <span className="dim mono nowrap">{e.current ? `updated ${ago(e.current.observedAt)}` : 'no price yet'}</span>
        </p>
      </header>
      <div className="grid-2">
        <div className="stack">
          <DealPanel deal={e.deal} manual />
          <PriceChart product={{ id: e.id, deal: e.deal, listings: [{ id: e.id, retailer: store }] }} points={e.prices.map((p) => ({ listingId: e.id, at: p.observedAt, cents: p.cents }))} />
        </div>
        <div className="stack">
          <Panel title="Update price"><PriceForm id={e.id} onSaved={reload} /></Panel>
          <Panel title="Target"><TargetForm entry={e} onSaved={reload} /></Panel>
          <Panel title="Details"><DetailsForm key={`${e.title}|${e.store}|${e.url}|${e.notes}`} entry={e} onSaved={reload} /></Panel>
          <PriceList entry={e} onChange={reload} />
        </div>
      </div>
    </div>
  );
}

function PriceForm({ id, onSaved }: { id: string; onSaved: () => void }) {
  const { run, busy, error, ok, setError } = useAction();
  const [start, setStart] = useState(() => localInput(new Date()));
  return (
    <form
      className="stack-sm"
      onSubmit={(ev) => {
        ev.preventDefault();
        const form = ev.currentTarget;
        const f = new FormData(form);
        const s = (k: string) => String(f.get(k) ?? '').trim();
        const cents = toCents(s('price'));
        if (cents === null) return setError(badAmount('the price'));
        const listCents = s('list') ? toCents(s('list')) : null;
        if (s('list') && listCents === null) return setError(badAmount('the list price'));
        // an untouched date means "now" (the server's clock)
        const at = s('at') && s('at') !== start ? new Date(s('at')).toISOString() : undefined;
        void run(async () => {
          await api(`/api/manual/${encodeURIComponent(id)}/prices`, { method: 'POST', body: { cents, inStock: f.get('inStock') === 'on', listCents, note: s('note'), ...(at ? { observedAt: at } : {}) } });
          form.reset();
          setStart(localInput(new Date()));
          onSaved();
        }, 'Price saved.');
      }}
    >
      <div className="row wl-pair">
        <Field id={`mp-price-${id}`} label="Price" name="price" required inputMode="decimal" className="input input-mono" placeholder="249.99" />
        <Field id={`mp-list-${id}`} label="List price (optional)" name="list" inputMode="decimal" className="input input-mono" placeholder="“was” price" />
      </div>
      <div className="row wl-pair">
        <Field key={start} id={`mp-at-${id}`} label="When" name="at" type="datetime-local" className="input mono" defaultValue={start} />
        <Field id={`mp-note-${id}`} label="Note (optional)" name="note" maxLength={200} placeholder="Weekend flyer" />
      </div>
      <label className="check"><input type="checkbox" name="inStock" defaultChecked /> In stock</label>
      <button className="btn btn-primary" disabled={busy} style={{ alignSelf: 'flex-start' }}>Save price</button>
      <Note error={error} ok={ok} />
    </form>
  );
}

function TargetForm({ entry, onSaved }: { entry: ManualEntryPage; onSaved: () => void }) {
  const { run, busy, error, ok, setError } = useAction();
  const [target, setTarget] = useState(entry.targetPriceCents != null ? (entry.targetPriceCents / 100).toFixed(2) : '');
  return (
    <form
      className="stack-sm"
      onSubmit={(ev) => {
        ev.preventDefault();
        const cents = target.trim() ? toCents(target) : null;
        if (target.trim() && cents === null) return setError(badAmount('a price'));
        void run(async () => {
          await api(`/api/manual/${encodeURIComponent(entry.id)}`, { method: 'PATCH', body: { targetPriceCents: cents } });
          onSaved();
        }, 'Target saved.');
      }}
    >
      {entry.targetPriceCents !== null && (
        <div className="row-between">
          {entry.targetReached
            ? <Status label="Target reached" tone="buy" />
            : <Status label={entry.current ? 'Not reached yet' : 'No price yet'} tone="unknown" />}
          <span className="mono small muted">≤ {money(entry.targetPriceCents, entry.deal.currency)}</span>
        </div>
      )}
      <div className="row" style={{ alignItems: 'flex-end', gap: 8 }}>
        <div className="field grow" style={{ flexBasis: 120 }}>
          <label className="label" htmlFor={`mt-${entry.id}`}>Target price</label>
          <input id={`mt-${entry.id}`} className="input input-mono" inputMode="decimal" placeholder="none" value={target} onChange={(ev) => setTarget(ev.target.value)} />
        </div>
        <button className="btn" disabled={busy}>Save</button>
      </div>
      <span className="hint">Shown as reached when a price you enter is at or under it.</span>
      <Note error={error} ok={ok} />
    </form>
  );
}

function DetailsForm({ entry, onSaved }: { entry: ManualEntry; onSaved: () => void }) {
  const router = useRouter();
  const { run, busy, error, ok, dialog } = useAction();
  const p = `md-${entry.id}`;
  return (
    <form
      className="stack-sm"
      onSubmit={(ev) => {
        ev.preventDefault();
        const f = new FormData(ev.currentTarget);
        const s = (k: string) => String(f.get(k) ?? '').trim();
        void run(async () => {
          await api(`/api/manual/${encodeURIComponent(entry.id)}`, { method: 'PATCH', body: { title: s('title'), store: s('store'), url: s('url') || null, notes: s('notes') } });
          onSaved();
        }, 'Saved.');
      }}
    >
      <Field id={`${p}-title`} label="Title" name="title" required maxLength={300} defaultValue={entry.title} />
      <Field id={`${p}-store`} label="Store" name="store" maxLength={100} defaultValue={entry.store} placeholder="Costco, Etsy seller, farmers market…" />
      <Field id={`${p}-url`} label="Link (optional)" name="url" type="url" inputMode="url" placeholder="https://" defaultValue={entry.url ?? ''} hint="Affiliate and tracking tags are stripped." />
      <div className="field">
        <label className="label" htmlFor={`${p}-notes`}>Notes</label>
        <textarea id={`${p}-notes`} className="textarea" name="notes" maxLength={2000} defaultValue={entry.notes} placeholder="Size, aisle, who sells it…" />
      </div>
      <div className="row">
        <button className="btn" disabled={busy}>Save details</button>
        <ConfirmButton confirm="Remove entry" disabled={busy} onConfirm={() => void run(async () => {
          await api(`/api/manual/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
          router.push('/tracking');
        })}>Remove</ConfirmButton>
      </div>
      <Note error={error} ok={ok} />
      {dialog}
    </form>
  );
}

function PriceList({ entry, onChange }: { entry: ManualEntryPage; onChange: () => void }) {
  const { run, busy, error } = useAction();
  const cur = entry.deal.currency;
  return (
    <Panel title="Prices you entered">
      {entry.prices.length === 0 ? <Empty>No prices yet. Add one above whenever you see it.</Empty> : (
        <ul className="list">
          {entry.prices.map((p) => (
            <li key={p.observedAt} className="stack-sm" style={{ gap: 4 }}>
              <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                <span className="mono small dim trunc">{when(p.observedAt, true)}</span>
                <span className="mono nowrap">{money(p.cents, cur)}</span>
              </div>
              <div className="row-between small">
                <span className="row" style={{ gap: 6, minWidth: 0 }}>
                  {!p.inStock && <span className="badge">out of stock</span>}
                  {p.listCents !== null && <span className="mono dim">list {money(p.listCents, cur)}</span>}
                  {p.note && <Trunc text={p.note} className="muted" />}
                </span>
                <ConfirmButton confirm="Delete" disabled={busy} onConfirm={() => void run(async () => {
                  await api(`/api/manual/${encodeURIComponent(entry.id)}/prices?at=${encodeURIComponent(p.observedAt)}`, { method: 'DELETE' });
                  onChange();
                })}>Delete</ConfirmButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Note error={error} />
    </Panel>
  );
}
