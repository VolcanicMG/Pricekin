'use client';
import type { Group, GroupBudget, MyGrab, RevealRequestForGrabber } from '@/lib/types';
import { api, money, toCents, useApi, when } from '../api';
import { Field, Note, useAction } from '../forms';
import { Empty, ExtLink, Panel, Trunc } from '../ui';
import { committed } from './giftsLogic';
import { day, estimateText, groupBy } from './util';

type Check = 'reserved' | 'bought' | 'wrapped';
const CHECK_BODY: Record<Check, { state: 'reserved' | 'bought'; wrapped: boolean }> = {
  reserved: { state: 'reserved', wrapped: false },
  bought: { state: 'bought', wrapped: false },
  wrapped: { state: 'bought', wrapped: true },
};

/** Gifts → Shopping: everything the viewer reserved or chipped in on, as a checklist, plus per-group budgets. */
export function Shopping() {
  const grabs = useApi<MyGrab[]>('/api/grabs?mine');
  const reveals = useApi<RevealRequestForGrabber[]>('/api/reveals?mine');
  const rows = [...(grabs.data ?? [])].sort((a, b) => (a.item.occasion?.onDate ?? '9999').localeCompare(b.item.occasion?.onDate ?? '9999'));
  const reload = () => {
    void grabs.reload();
    void reveals.reload();
  };
  return (
    <div className="grid-2">
      <div className="stack">
        <Note error={grabs.error} />
        {grabs.loading && !grabs.data && <p className="dim">Loading…</p>}
        {grabs.data?.length === 0 && <Empty>Nothing here yet. Reserve or chip in on something from a group.</Empty>}
        {groupBy(rows, (r) => r.item.occasion?.id ?? '').map(([key, list]) => {
          const o = list[0]!.item.occasion;
          return (
            <Panel key={key || 'none'} title={o ? `${o.name} · ${day(o.onDate)}` : 'No occasion'}>
              <ul className="list">
                {list.map((g) => (
                  <li key={g.grab.id}>
                    <CheckRow g={g} asks={(reveals.data ?? []).filter((r) => r.item.id === g.item.id)} onChange={reload} />
                  </li>
                ))}
              </ul>
            </Panel>
          );
        })}
      </div>
      <Budgets grabs={grabs.data ?? []} />
    </div>
  );
}

function CheckRow({ g: { grab, item }, asks, onChange }: { g: MyGrab; asks: RevealRequestForGrabber[]; onChange: () => void }) {
  const { run, busy, error, dialog } = useAction();
  const check: Check = grab.wrapped ? 'wrapped' : grab.state;
  const active = item.status === 'active';
  const patch = (body: unknown) => void run(() => api(`/api/items/${encodeURIComponent(item.id)}/grab`, { method: 'PATCH', body })).then((ok) => ok && onChange());
  const p = `sh-${grab.id}`;
  return (
    <article className={`wl-item ${active ? '' : 'wl-dim'}`} aria-label={item.title}>
      <div className="row-between">
        <span className="grow">
          <ExtLink url={item.url} className="trunc"><Trunc as="strong" text={item.title} /></ExtLink>
          <Trunc className="small dim" text={`For ${item.owner.displayName}`} />
        </span>
        <span className="row" style={{ gap: 6, flex: 'none' }}>
          {!active && <span className="badge">{item.status}</span>}
          {item.mode === 'group' ? <span className="mono small">{money(grab.amountCents)}</span> : item.product?.cents != null ? <span className="mono small">{money(item.product.cents)}</span> : item.manualPrice && <span className="mono small">≈ {money(item.manualPrice.cents)}</span>}
        </span>
      </div>
      {item.mode === 'solo' && item.product?.cents == null && item.manualPrice && <p className="small dim ai-hint" style={{ margin: 0 }}>{estimateText(item.manualPrice)}</p>}
      <fieldset className="wl-fieldset seg" disabled={busy || item.status === 'removed'}>
        <legend className="sr-only">Checklist for {item.title}</legend>
        {(['reserved', 'bought', 'wrapped'] as const).map((c) => (
          <label key={c} className="seg-opt">
            <input type="radio" name={`${p}-check`} checked={check === c} onChange={() => patch(CHECK_BODY[c])} />
            <span>{c === 'reserved' ? 'Reserved' : c === 'bought' ? 'Bought' : 'Wrapped'}</span>
          </label>
        ))}
      </fieldset>
      {item.mode === 'group' && check === 'reserved' && <span className="hint">Marking it bought marks the whole group gift bought.</span>}
      <form className="row wl-chip" onSubmit={(e) => { e.preventDefault(); patch({ privateNote: String(new FormData(e.currentTarget).get('privateNote') ?? '') }); }}>
        <Field id={`${p}-pnote`} label="Private note" name="privateNote" maxLength={2000} defaultValue={grab.privateNote} hint="Only you see this." />
        <button className="btn btn-sm" disabled={busy}>Save</button>
      </form>
      {asks.map((r) => <AskNote key={r.id} r={r} onChange={onChange} />)}
      <Note error={error} />
      {dialog}
    </article>
  );
}

/** v0.16 A2: a fellow member asked who's getting it. Accepting shows them your name; nobody else (never the owner). */
function AskNote({ r, onChange }: { r: RevealRequestForGrabber; onChange: () => void }) {
  const { run, busy, error, dialog } = useAction();
  const post = (path: string, body?: unknown) => void run(() => api(`/api/reveals/${encodeURIComponent(r.id)}/${path}`, { method: 'POST', body })).then((ok) => ok && onChange());
  return (
    <div className="wl-reveal stack-sm small" role="group" aria-label={`${r.asker?.displayName ?? 'A group member'} asked`}>
      <span><Trunc as="strong" text={r.asker?.displayName ?? 'A group member'} /> asked who&apos;s getting this · <span className="dim">{when(r.createdAt)}</span></span>
      {r.myAnswer === null && (
        <>
          <span className="muted">Accept shows them your name (only them, never {r.item.owner.displayName}). Decline and they&apos;re never told you said no.</span>
          <div className="row">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('answer', { answer: 'accepted' })}>Accept</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('answer', { answer: 'declined' })}>Decline</button>
          </div>
        </>
      )}
      {r.myAnswer === 'accepted' && (
        <div className="row-between">
          <span className="muted grow">You told them. Withdrawing removes your name from what they see.</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('withdraw')}>Withdraw</button>
        </div>
      )}
      {r.myAnswer === 'declined' && <span className="muted">You declined. They aren&apos;t told.</span>}
      {r.myAnswer === 'withdrawn' && <span className="muted">You withdrew your name.</span>}
      <Note error={error} />
      {dialog}
    </div>
  );
}

/**
 * Per-group budgets, stored server-side (private to you, deleted when you leave the group), against what you've
 * committed: a reservation counts the item's price, a contribution your pledge.
 */
function Budgets({ grabs }: { grabs: MyGrab[] }) {
  const groups = useApi<Group[]>('/api/groups');
  const budgets = useApi<GroupBudget[]>('/api/budgets');
  return (
    <Panel title="Budgets">
      <div className="stack">
        <Note error={groups.error ?? budgets.error} />
        {groups.data?.length === 0 && <p className="small dim">Join a group to set a budget for it.</p>}
        {groups.data?.map((g) => (
          <BudgetRow key={g.id} g={g} budget={budgets.data?.find((b) => b.groupId === g.id)} grabs={grabs} onSaved={() => void budgets.reload()} />
        ))}
      </div>
    </Panel>
  );
}

function BudgetRow({ g, budget, grabs, onSaved }: { g: Group; budget: GroupBudget | undefined; grabs: MyGrab[]; onSaved: () => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  const { cents, unknown } = committed(grabs, g.id);
  const max = budget?.maxCents ?? null;
  const p = `bud-${g.id}`;
  const fmt = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2));
  return (
    <section className="stack-sm" aria-label={`Budget for ${g.name}`}>
      <Trunc as="h3" text={g.name} className="wl-title" />
      <p className="small">
        <span className="mono">{money(cents)}</span> committed
        {budget && (budget.minCents !== null || max !== null) && <> of <span className="mono">{budget.minCents !== null ? money(budget.minCents) : '—'} to {max !== null ? money(max) : 'any'}</span></>}
        {unknown > 0 && <span className="dim"> · {unknown} without a known price</span>}
      </p>
      {max !== null && max > 0 && <progress className={`wl-progress ${cents > max ? 'wl-over' : ''}`} value={Math.min(cents, max)} max={max} aria-label={`Committed toward the ${g.name} budget`} />}
      {max !== null && cents > max && <p role="status" className="small note note-error">Over budget by {money(cents - max)}.</p>}
      <form
        key={`${budget?.minCents}-${budget?.maxCents}`}
        className="row wl-chip"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const c = (k: string) => { const s = String(f.get(k) ?? '').trim(); return s ? toCents(s) : null; };
          void run(() => api(`/api/budgets/${encodeURIComponent(g.id)}`, { method: 'PUT', body: { minCents: c('min'), maxCents: c('max') } }), 'Saved.').then((done) => done && onSaved());
        }}
      >
        <Field id={`${p}-min`} label="From" name="min" inputMode="decimal" className="input mono" defaultValue={fmt(budget?.minCents)} />
        <Field id={`${p}-max`} label="To" name="max" inputMode="decimal" className="input mono" defaultValue={fmt(budget?.maxCents)} />
        <button className="btn btn-sm" disabled={busy}>Save</button>
      </form>
      <Note error={error} ok={ok} />
      {dialog}
    </section>
  );
}
