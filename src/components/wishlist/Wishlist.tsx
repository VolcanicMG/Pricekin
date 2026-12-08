'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { Group, ItemType, Notification as Notif, Occasion, OwnerItem } from '@/lib/types';
import { api, ApiFailure, money, toCents, useApi } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { CheckReason } from '../catalog/CheckReason';
import { AmazonNote, Empty, ExtLink, Loading, Panel, ProductImage, Spinner, Trunc, VerdictBadge } from '../ui';
import { TypeOptions, typeLabel } from './ItemTypeField';
import { useLinkDetails } from './LinkDetails';
import { takeShare, type Shared } from './share';
import { ShareTip } from './ShareTip';
import { usePricePoll } from '../usePricePoll';
import { day, estimateText, groupBy, itemDomId, today, useJumpToItem } from './util';

type Ctx = { occ: Occasion[]; grp: Group[]; reloadOcc: () => void };
type PastNotif = Extract<Notif, { kind: 'occasion_past' }>;
const NEW_OCC = '__new';

/**
 * Owner's wishlist (Gifts → My wishlist). A1: renders item fields only. Nothing here may hint at grab state,
 * so every item looks and behaves the same whether 0, 1 or N people grabbed it. Occasions are set inline on items.
 */
export function Wishlist({ jumpTo = null }: { jumpTo?: string | null }) {
  const items = useApi<OwnerItem[]>('/api/items?owner=me');
  const occasions = useApi<Occasion[]>('/api/occasions');
  const groups = useApi<Group[]>('/api/groups');
  const notifs = useApi<Notif[]>('/api/notifications');
  const ctx: Ctx = { occ: occasions.data ?? [], grp: groups.data ?? [], reloadOcc: () => void occasions.reload() };
  const occOf = (id: string | null) => ctx.occ.find((o) => o.id === id);
  const all = (items.data ?? []).filter((i) => i.status !== 'removed');
  const active = all.filter((i) => i.status === 'active').sort((a, b) => (occOf(a.occasionId)?.onDate ?? '9999').localeCompare(occOf(b.occasionId)?.onDate ?? '9999'));
  const past = all.filter((i) => i.status === 'past');
  const prompts = (notifs.data ?? []).filter((n): n is PastNotif => n.kind === 'occasion_past' && !n.readAt);
  const reload = () => {
    void items.reload();
    void occasions.reload();
  };
  useJumpToItem(jumpTo, !!items.data && !!occasions.data);
  // a share from the phone (/share) waits in this tab's storage; read once after mount (no SSR storage)
  const [shared, setShared] = useState<Shared | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage exists only after hydration
  useEffect(() => setShared(takeShare()), []);
  const polling = usePricePoll(all.filter((i) => i.priceCheck?.state === 'pending').map((i) => i.id).join(','), items.reload);

  return (
    <div className="stack">
      {prompts.map((n) => (
        <RelistPrompt key={n.id} n={n} items={items.data ?? []} onDone={() => { void notifs.reload(); void items.reload(); }} />
      ))}
      <div className="grid-2">
        <div className="stack">
          <Note error={items.error} />
          {items.loading && !items.data && <Loading />}
          {items.data && active.length === 0 && <Empty>Nothing on your list yet. Add the first thing you&apos;d like.</Empty>}
          {groupBy(active, (i) => i.occasionId ?? '').map(([occId, rows]) => {
            const o = occOf(occId || null);
            return (
              <Panel key={occId || 'none'} title={o ? `${o.name} · ${day(o.onDate)}` : 'No occasion'}>
                <ul className="list">
                  {rows.map((i) => <li key={i.id}><OwnerItemRow item={i} ctx={ctx} onChange={reload} polling={polling} /></li>)}
                </ul>
              </Panel>
            );
          })}
          {past.length > 0 && (
            <details className="panel">
              <summary><h2 className="label wl-inline">Past · {past.length}</h2></summary>
              <ul className="list">
                {past.map((i) => <li key={i.id}><OwnerItemRow item={i} ctx={ctx} onChange={reload} polling={polling} /></li>)}
              </ul>
            </details>
          )}
        </div>
        <div className="stack">
          <Panel title="Add an item" focal>
            <ShareTip />
            <ItemForm ctx={ctx} onSaved={reload} shared={shared} />
          </Panel>
          <OccasionsPanel occ={ctx.occ} error={occasions.error} onChange={reload} />
        </div>
      </div>
    </div>
  );
}

function OwnerItemRow({ item, ctx, onChange, polling }: { item: OwnerItem; ctx: Ctx; onChange: () => void; polling: boolean }) {
  const [editing, setEditing] = useState(false);
  const [cleaned, setCleaned] = useState(false);
  const { run, busy, error, dialog } = useAction();
  const shared = ctx.grp.filter((g) => item.groupIds.includes(g.id));
  const guessed = item.typeSource !== null && item.typeSource !== 'owner';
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
    <article id={itemDomId(item.id)} className="wl-item" aria-label={item.title}>
      <div className="row-between">
        <ProductImage imageId={item.product?.imageId} size={44} />
        <Trunc as="h3" text={item.title} className="grow wl-title" />
        {item.groupIds.length === 0 && <span className="badge">Private draft</span>}
      </div>
      <p className="small muted wl-meta">
        <span className="mono">Priority {item.priority}/5</span>
        {shared.length > 0 && <span> · Shared to {shared.map((g) => g.name).join(', ')}</span>}
      </p>
      {item.notes && <p className="small muted">{item.notes}</p>}
      {cleaned && <p role="status" className="note small">Link cleaned: tracking or affiliate parameters removed.</p>}
      <div className="row small">
        {item.product && (
          <>
            <span className="mono">{money(item.product.cents)}</span>
            <VerdictBadge verdict={item.product.verdict} />
          </>
        )}
        {item.product?.cents == null && item.manualPrice && <span className="muted ai-hint">{estimateText(item.manualPrice, 'your')}</span>}
        {item.url && <ExtLink url={item.url}>Store link ↗</ExtLink>}
        {item.productId && <Link prefetch={false} href={`/products/${encodeURIComponent(item.productId)}`}>Price history</Link>}
      </div>
      <AmazonNote url={item.url} />
      {item.priceCheck?.state === 'pending' && (
        <p className="small muted row" style={{ margin: 0, gap: 6 }} aria-live="polite">
          {polling ? <><Spinner /> Getting the price…</> : 'Price check queued; it shows here once the store has been read.'}
        </p>
      )}
      {item.priceCheck?.state === 'failed' && <CheckReason status={item.priceCheck.status} failReason={item.priceCheck.failReason} retailer={item.priceCheck.retailer} />}
      {item.trackNote && (
        <p className="small muted" style={{ margin: 0 }}>
          {item.trackNote === 'track_limit'
            ? <>Not price-tracked yet: you&apos;re at the tracking limit. <Link prefetch={false} href="/tracking">Untrack something</Link>, then{' '}</>
            : <>Not price-tracked yet ·{' '}</>}
          <button type="button" className="btn-link" disabled={busy} onClick={() => void run(() => api(`/api/items/${item.id}`, { method: 'PATCH', body: { url: item.url } })).then((ok) => ok && onChange())}>Track now</button>
        </p>
      )}
      <div className="row">
        {item.status === 'active' && (
          <select
            className="select select-sm wl-type"
            aria-label={`Type of ${item.title}`}
            value={guessed ? '' : (item.type ?? '')}
            disabled={busy}
            onChange={(e) => void run(() => api(`/api/items/${item.id}`, { method: 'PATCH', body: { type: (e.target.value || null) as ItemType | null } })).then((ok) => ok && onChange())}
          >
            <option value="">{guessed || !item.type ? `${typeLabel(item.type)} (guessed)` : 'Guess for me'}</option>
            <TypeOptions />
          </select>
        )}
        {item.status === 'active' && <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>Edit</button>}
        <ConfirmButton confirm="Remove item" disabled={busy} onConfirm={() => void run(() => api(`/api/items/${item.id}`, { method: 'DELETE' })).then((ok) => ok && onChange())}>
          Remove
        </ConfirmButton>
      </div>
      <Note error={error} />
      {dialog}
    </article>
  );
}

/**
 * v0.26: the `manualPrice` body part, only when the typed estimate or store changed (so its date stays honest).
 * @throws ApiFailure on an unreadable amount.
 */
function manualPriceChange(item: OwnerItem | undefined, amount: string, store: string): { manualPrice?: { cents: number; store: string | null } | null } {
  const cents = amount ? toCents(amount) : null;
  if (amount && cents === null) throw new ApiFailure('bad_request', 'Enter your price like 24.99.', 400);
  const cur = item?.manualPrice ?? null;
  if (cents === null) return cur ? { manualPrice: null } : {};
  if (cur && cur.cents === cents && (cur.store ?? '') === store) return {};
  return { manualPrice: { cents, store: store || null } };
}

/** Add (no `item`) or edit form. No gift type: givers choose solo or group (v0.12). The occasion and its date are set here. */
function ItemForm({ item, ctx, onSaved, onCancel, shared = null }: { item?: OwnerItem; ctx: Ctx; onSaved: (saved: OwnerItem) => void; onCancel?: () => void; shared?: Shared | null }) {
  const { run, busy, error, ok, dialog } = useAction();
  const [picked, setPicked] = useState<string[]>(item?.groupIds ?? []);
  const [occId, setOccId] = useState(item?.occasionId ?? '');
  const [cleaned, setCleaned] = useState(false);
  const p = item?.id ?? 'new';
  const current = ctx.occ.find((o) => o.id === occId);
  const formRef = useRef<HTMLFormElement>(null);
  const link = useLinkDetails(formRef, item?.url ?? '');
  const { prefill } = link;
  useEffect(() => {
    if (shared) prefill(shared.title, shared.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per share; `prefill` is recreated every render
  }, [shared]);

  return (
    <form
      ref={formRef}
      className="stack-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const str = (k: string) => String(f.get(k) ?? '').trim();
        let saved: OwnerItem | undefined;
        const done = await run(async () => {
          let occasionId: string | null = occId || null;
          if (occId === NEW_OCC) {
            occasionId = (await api<Occasion>('/api/occasions', { method: 'POST', body: { name: str('occName'), onDate: str('occDate'), recurs: f.get('occYearly') ? 'yearly' : null } })).id;
          } else if (current && str('occDate') && str('occDate') !== current.onDate.slice(0, 10)) {
            await api(`/api/occasions/${encodeURIComponent(current.id)}`, { method: 'PATCH', body: { onDate: str('occDate') } });
          }
          const body = {
            title: str('title'),
            url: str('url') || null,
            notes: str('notes'),
            priority: Number(str('priority')),
            occasionId,
            groupIds: picked,
            ...(str('type') ? { type: str('type') } : item?.typeSource === 'owner' ? { type: null } : {}),
            ...manualPriceChange(item, str('estimate'), str('estimateStore')),
          };
          saved = await api<OwnerItem>(item ? `/api/items/${item.id}` : '/api/items', { method: item ? 'PATCH' : 'POST', body });
        }, item ? null : 'Added.');
        if (occId === NEW_OCC || current) ctx.reloadOcc();
        if (!done || !saved) return;
        if (!item) {
          setCleaned(!!saved.cleanedAffiliateTag);
          form.reset();
          setPicked([]);
          setOccId('');
          link.reset();
        }
        onSaved(saved);
      }}
    >
      {shared && !shared.url && <p className="small muted" role="status">No link in what you shared, so it went into the title.</p>}
      <Field id={`${p}-title`} label="Title" name="title" required maxLength={300} defaultValue={item?.title} />
      <Field id={`${p}-url`} label="Link (optional)" name="url" type="url" inputMode="url" placeholder="https://" defaultValue={item?.url ?? ''} hint="Affiliate and tracking tags are stripped." {...link.urlProps} />
      {link.panel}
      <div className="field">
        <label className="label" htmlFor={`${p}-notes`}>Notes</label>
        <textarea id={`${p}-notes`} className="textarea" name="notes" maxLength={2000} defaultValue={item?.notes} placeholder="Size, colour, anything that helps" />
      </div>
      <div className="row wl-pair">
        <Field id={`${p}-estimate`} label="Your price (optional)" name="estimate" inputMode="decimal" className="input input-mono" defaultValue={item?.manualPrice ? (item.manualPrice.cents / 100).toFixed(2) : ''} hint="For things Pricekin can't check. Givers see it as your estimate." />
        <Field id={`${p}-estimate-store`} label="Where" name="estimateStore" maxLength={100} placeholder="Craft fair" defaultValue={item?.manualPrice?.store ?? ''} />
      </div>
      <div className="row wl-pair">
        <div className="field grow">
          <label className="label" htmlFor={`${p}-priority`}>Priority</label>
          <select id={`${p}-priority`} className="select" name="priority" defaultValue={item?.priority ?? 3}>
            {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n}{n === 5 ? ' · most wanted' : n === 1 ? ' · nice to have' : ''}</option>)}
          </select>
        </div>
        <div className="field grow">
          <label className="label" htmlFor={`${p}-type`}>Type</label>
          <select id={`${p}-type`} className="select" name="type" defaultValue={item?.typeSource === 'owner' ? (item.type ?? '') : ''}>
            <option value="">Guess for me</option>
            <TypeOptions />
          </select>
        </div>
      </div>
      <fieldset className="wl-fieldset stack-sm">
        <legend className="label">Occasion</legend>
        <div className="row wl-pair">
          <div className="field grow">
            <label className="label sr-only" htmlFor={`${p}-occ`}>Occasion</label>
            <select id={`${p}-occ`} className="select" value={occId} onChange={(e) => setOccId(e.target.value)}>
              <option value="">No occasion</option>
              {ctx.occ.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              <option value={NEW_OCC}>New occasion…</option>
            </select>
          </div>
          {occId && (
            <div className="field grow">
              <label className="label" htmlFor={`${p}-occdate`}>For date</label>
              <input key={occId} id={`${p}-occdate`} className="input mono" type="date" name="occDate" required={occId === NEW_OCC} defaultValue={current?.onDate.slice(0, 10) ?? ''} />
            </div>
          )}
        </div>
        {occId === NEW_OCC && (
          <>
            <Field id={`${p}-occname`} label="Occasion name" name="occName" required maxLength={100} placeholder="Birthday" />
            <label className="check"><input type="checkbox" name="occYearly" /> Repeats every year</label>
          </>
        )}
        {current && <span className="hint">Changing the date moves it for every item on {current.name}.</span>}
        {occId && <span className="hint">The day after, items on it move to Past and you&apos;re asked which to re-list.</span>}
      </fieldset>
      <fieldset className="wl-fieldset stack-sm wl-checks">
        <legend className="label">Share to groups</legend>
        {ctx.grp.length === 0 && <span className="hint">You&apos;re not in any groups yet. <Link prefetch={false} href="/gifts?view=groups">Create or join one</Link>.</span>}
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

/** The owner's occasions: rename, re-date, repeat yearly or delete (items on a deleted one keep no occasion). */
function OccasionsPanel({ occ, error, onChange }: { occ: Occasion[]; error: unknown; onChange: () => void }) {
  const t = today();
  const isPast = (o: Occasion) => o.recurs !== 'yearly' && o.onDate.slice(0, 10) < t;
  const sorted = [...occ].sort((a, b) => a.onDate.localeCompare(b.onDate));
  return (
    <Panel title="Occasions">
      <Note error={error} />
      {occ.length === 0 && <p className="small dim">Pick &ldquo;New occasion…&rdquo; on an item to add one.</p>}
      <ul className="list">
        {sorted.map((o) => <li key={o.id} className={isPast(o) ? 'wl-dim' : ''}><OccasionRow o={o} onChange={onChange} /></li>)}
      </ul>
    </Panel>
  );
}

function OccasionRow({ o, onChange }: { o: Occasion; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const { run, busy, error, dialog } = useAction();
  if (editing) {
    return (
      <form
        className="stack-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body = { name: String(f.get('name') ?? '').trim(), onDate: String(f.get('onDate')), recurs: f.get('yearly') ? 'yearly' : null };
          if (await run(() => api(`/api/occasions/${encodeURIComponent(o.id)}`, { method: 'PATCH', body }))) {
            setEditing(false);
            onChange();
          }
        }}
      >
        <Field id={`${o.id}-oname`} label="Name" name="name" required maxLength={100} defaultValue={o.name} />
        <Field id={`${o.id}-odate`} label="Date" name="onDate" type="date" required defaultValue={o.onDate.slice(0, 10)} className="input mono" />
        <label className="check"><input type="checkbox" name="yearly" defaultChecked={o.recurs === 'yearly'} /> Repeats every year</label>
        <Note error={error} />
        <div className="row">
          <button className="btn btn-sm" disabled={busy}>Save</button>
          <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>Cancel</button>
        </div>
        {dialog}
      </form>
    );
  }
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
