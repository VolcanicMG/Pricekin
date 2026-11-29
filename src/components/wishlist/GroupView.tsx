'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import type { GroupDetail, InviteRow, Me, MemberItem } from '@/lib/types';
import { api, ApiFailure, money, toCents, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, ExtLink, Panel, Trunc } from '../ui';
import { A9_NOTE, groupBy, isNotFound } from './util';

export function GroupView({ id }: { id: string }) {
  const gid = encodeURIComponent(id);
  const detail = useApi<GroupDetail>(`/api/groups/${gid}`);
  const items = useApi<MemberItem[]>(`/api/items?group=${gid}`);
  const me = useApi<Me>('/api/me');
  const router = useRouter();
  const { run, busy, error, dialog } = useAction();
  const g = detail.data;

  if (isNotFound(detail.error)) return <Empty>Not found. <Link prefetch={false} href="/groups">Back to groups</Link></Empty>;
  if (!g) return detail.error ? <Note error={detail.error} /> : <p className="dim">Loading…</p>;
  const admin = g.myRole === 'admin';

  return (
    <div className="stack">
      <div className="row-between">
        <Trunc as="h1" text={g.name} className="grow wl-title" />
        <ConfirmButton confirm="Leave group" disabled={busy} onConfirm={() => void run(() => api(`/api/groups/${gid}/members/me`, { method: 'DELETE' })).then((ok) => ok && router.push('/groups'))}>
          Leave
        </ConfirmButton>
      </div>
      <Note error={error} />
      {dialog}
      <div className="grid-2">
        <Panel title="Wishlists">
          <p className="small dim">{A9_NOTE}</p>
          <Note error={items.error} />
          {items.loading && !items.data && <p className="dim">Loading…</p>}
          {items.data?.length === 0 && <Empty>No one has shared anything to this group yet.</Empty>}
          <div className="stack">
            {groupBy(items.data ?? [], (i) => i.owner.id).map(([ownerId, rows]) => (
              <section key={ownerId} className="stack-sm" aria-label={`${rows[0]!.owner.displayName}'s list`}>
                <Trunc as="h3" text={rows[0]!.owner.displayName} className="wl-title" />
                <ul className="list">
                  {rows.map((i) => <li key={i.id}><MemberItemCard item={i} onChange={() => void items.reload()} /></li>)}
                </ul>
              </section>
            ))}
          </div>
        </Panel>
        <div className="stack">
          <Panel title={`Members · ${g.members.length}`}>
            <ul className="list">
              {g.members.map((m) => (
                <li key={m.userId} className="row-between">
                  <span className="grow">
                    <Trunc as="strong" text={m.displayName} />
                    <span className="small dim">{m.role === 'admin' ? 'Admin · ' : ''}joined {when(m.joinedAt)}</span>
                  </span>
                  {admin && m.userId !== me.data?.id && (
                    <ConfirmButton confirm="Remove" disabled={busy} onConfirm={() => void run(() => api(`/api/groups/${gid}/members/${encodeURIComponent(m.userId)}`, { method: 'DELETE' })).then((ok) => { if (ok) void detail.reload(); })}>
                      Remove
                    </ConfirmButton>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
          {admin && <AdminTools gid={gid} name={g.name} onChange={() => void detail.reload()} />}
        </div>
      </div>
    </div>
  );
}

function AdminTools({ gid, name, onChange }: { gid: string; name: string; onChange: () => void }) {
  const rename = useAction();
  const invite = useAction();
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <Panel title="Admin">
      <div className="stack">
        <form
          className="stack-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            const n = String(new FormData(e.currentTarget).get('name') ?? '').trim();
            if (await rename.run(() => api(`/api/groups/${gid}`, { method: 'PATCH', body: { name: n } }), 'Renamed.')) onChange();
          }}
        >
          <Field label="Group name" name="name" required maxLength={120} defaultValue={name} />
          <Note error={rename.error} ok={rename.ok} />
          <button className="btn btn-sm wl-self-start" disabled={rename.busy}>Rename</button>
          {rename.dialog}
        </form>
        <div className="stack-sm">
          <p className="small muted">Invite links are single-use. New people need an admin to approve their account.</p>
          {url ? (
            <>
              <Field label="Invite link (shown once)" name="invite" readOnly value={url} className="input mono" data-testid="invite-link" onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="btn btn-sm wl-self-start" onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-sm wl-self-start"
              disabled={invite.busy}
              onClick={() => void invite.run(async () => setUrl((await api<{ invite: InviteRow; url: string }>(`/api/groups/${gid}/invites`, { method: 'POST', body: {} })).url))}
            >
              Create invite link
            </button>
          )}
          <Note error={invite.error} />
          {invite.dialog}
        </div>
      </div>
    </Panel>
  );
}

/**
 * A button that opens a goal form for a group gift: a required goal plus the giver's own optional amount.
 * `children` render beside the opener (the other action on an available item).
 */
function GoalForm({ p, busy, open, submit, onSubmit, children }: {
  p: string; busy: boolean; open: string; submit: string;
  onSubmit: (b: { targetCents: number; amountCents?: number }) => void; children?: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  if (!shown) {
    return (
      <div className="row">
        {children}
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setShown(true)}>{open}</button>
      </div>
    );
  }
  return (
    <form
      className="row wl-chip"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const targetCents = toCents(String(f.get('goal') ?? ''));
        const amountCents = toCents(String(f.get('amount') ?? ''));
        if (!targetCents) return;
        onSubmit({ targetCents, ...(amountCents !== null ? { amountCents } : {}) });
      }}
    >
      <Field id={`${p}-goal`} label="Goal amount" name="goal" type="number" min="0.01" max="10000000" step="0.01" inputMode="decimal" required className="input mono" />
      <Field id={`${p}-mine`} label="Your amount (optional)" name="amount" type="number" min="0" step="0.01" inputMode="decimal" className="input mono" />
      <button className="btn btn-sm" disabled={busy}>{submit}</button>
      <button type="button" className="btn btn-sm" onClick={() => setShown(false)}>Cancel</button>
    </form>
  );
}

const CLAIM = { none: 'Available', reserved: 'Reserved', bought: 'Bought' } as const;
const FUNDED = { open: 'Open', funded: 'Funded', bought: 'Bought' } as const;

/** One item exactly as the view matrix allows (contract, Anonymity). */
function MemberItemCard({ item, onChange }: { item: MemberItem; onChange: () => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  const path = `/api/items/${encodeURIComponent(item.id)}/grab`;
  const grab = (method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) =>
    void run(async () => {
      try {
        await api(path, { method, body });
      } catch (e) {
        // v0.12: someone claimed or released it meanwhile; reload so the card shows the new state.
        if (e instanceof ApiFailure && e.code === 'claim_changed') onChange();
        throw e;
      }
    }).then((done) => done && onChange());
  const p = `g-${item.id}`;

  return (
    <article className="wl-item" aria-label={item.title}>
      <div className="row-between">
        <Trunc as="strong" text={item.title} className="grow" />
        {item.mode === 'solo'
          ? <span className={`badge claim claim-${item.claim}`}>{CLAIM[item.claim]}</span>
          : <span className={`badge claim claim-${item.funded}`}>{FUNDED[item.funded]}</span>}
      </div>
      <p className="small muted wl-meta">
        <span className="mono">Priority {item.priority}/5</span>
        {item.mode === 'group' && <span> · Group gift{item.targetCents !== null && <> · target <span className="mono">{money(item.targetCents)}</span></>}</span>}
      </p>
      {item.notes && <p className="small muted">{item.notes}</p>}
      <div className="row small">
        {item.url && <ExtLink url={item.url}>Store link ↗</ExtLink>}
        {item.productId && <Link prefetch={false} href={`/products/${encodeURIComponent(item.productId)}`}>Price history</Link>}
      </div>

      {/* v0.12: an unclaimed item; the first giver picks the gift type. */}
      {item.mode === 'solo' && item.viewer === 'member' && item.claim === 'none' && (
        <GoalForm p={p} busy={busy} open="Start a group gift" submit="Start group gift" onSubmit={(b) => grab('POST', { intent: 'start_group', ...b })}>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => grab('POST', { intent: 'solo' })}>I&apos;ll get it</button>
        </GoalForm>
      )}

      {item.mode === 'solo' && item.viewer === 'grabber' && (
        <form
          className="wl-mine stack-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            grab('PATCH', { state: f.get('state'), note: String(f.get('note') ?? '') });
          }}
        >
          <p className="small"><strong>You {item.myGrab.state} this.</strong></p>
          <div className="field">
            <label className="label" htmlFor={`${p}-state`}>State</label>
            <select id={`${p}-state`} className="select" name="state" defaultValue={item.myGrab.state}>
              <option value="reserved">Reserved</option>
              <option value="bought">Bought</option>
            </select>
          </div>
          <Field id={`${p}-note`} label="Private note" name="note" maxLength={500} defaultValue={item.myGrab.note} />
          <div className="row">
            <button className="btn btn-sm" disabled={busy}>Save</button>
            <ConfirmButton confirm="Let it go" disabled={busy} onConfirm={() => grab('DELETE')}>Un-grab</ConfirmButton>
          </div>
        </form>
      )}
      {item.mode === 'solo' && item.viewer === 'grabber' && item.myGrab.state === 'reserved' && (
        <GoalForm p={p} busy={busy} open="Turn into a group gift" submit="Make it a group gift" onSubmit={(b) => grab('PATCH', b)} />
      )}

      {item.mode === 'group' && item.viewer === 'member' && (
        <>
          <p className="small mono dim">contributors: {item.contributors}</p>
          {item.funded !== 'bought' && (
            <form
              className="row wl-chip"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                grab('POST', { intent: 'join_group', amountCents: toCents(String(f.get('amount') ?? '')), note: String(f.get('note') ?? '') });
              }}
            >
              <Field id={`${p}-amount`} label="Amount (optional)" name="amount" type="number" min="0" step="0.01" inputMode="decimal" className="input mono" />
              <Field id={`${p}-cnote`} label="Note to contributors" name="note" maxLength={500} />
              <button className="btn btn-sm" disabled={busy}>Chip in</button>
            </form>
          )}
        </>
      )}

      {item.mode === 'group' && item.viewer === 'contributor' && (
        <div className="wl-mine stack-sm">
          {item.targetCents !== null && (() => {
            const sum = item.contributors.reduce((s, c) => s + (c.amountCents ?? 0), 0);
            return (
              <div className="stack-sm">
                <progress className="wl-progress" value={Math.min(sum, item.targetCents)} max={item.targetCents || 1} aria-label="Pledged toward target" />
                <span className="small mono dim">{money(sum)} of {money(item.targetCents)}</span>
              </div>
            );
          })()}
          <ul className="list small">
            {item.contributors.map((c, n) => (
              <li key={n} className="stack-sm">
                <span className="row-between">
                  <span className="grow"><Trunc text={`${c.displayName ?? 'A contributor'}${c.isMe ? ' (you)' : ''}`} /></span>
                  <span className="row" style={{ gap: 6 }}>
                    <span className="mono">{money(c.amountCents)}</span>
                    <span className="badge">{c.state}</span>
                  </span>
                </span>
                {c.note && <span className="muted">{c.note}</span>}
              </li>
            ))}
          </ul>
          <form
            className="row wl-chip"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              grab('PATCH', { amountCents: toCents(String(f.get('amount') ?? '')), note: String(f.get('note') ?? '') });
            }}
          >
            <Field id={`${p}-amount`} label="Your amount" name="amount" type="number" min="0" step="0.01" inputMode="decimal" className="input mono" defaultValue={item.myGrab.amountCents != null ? (item.myGrab.amountCents / 100).toFixed(2) : ''} />
            <Field id={`${p}-cnote`} label="Your note" name="note" maxLength={500} defaultValue={item.myGrab.note} />
            <button className="btn btn-sm" disabled={busy}>Save</button>
          </form>
          <div className="row">
            {item.funded !== 'bought' && <ConfirmButton className="btn btn-sm" confirm="Yes, it's bought" disabled={busy} onConfirm={() => grab('PATCH', { state: 'bought' })}>Mark gift bought</ConfirmButton>}
            <ConfirmButton confirm="Drop out" disabled={busy} onConfirm={() => grab('DELETE')}>Drop out</ConfirmButton>
          </div>
        </div>
      )}
      <Note error={error} ok={ok} />
      {dialog}
    </article>
  );
}
