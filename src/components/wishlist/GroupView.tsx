'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { GroupDetail, GroupInvitation, InvitableUser, InviteRow, InviteUserResult, ItemType, Me, MemberItem, Occasion, OwnerItem, RevealAsk } from '@/lib/types';
import { api, ApiFailure, money, toCents, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { AmazonNote, Empty, ExtLink, Loading, Panel, ProductImage, Trunc, VerdictBadge } from '../ui';
import { filterRows, rowStatus, sortRows, SORTS, type GroupRow, type RowStatus, type SortKey, type StatusFilter } from './giftsLogic';
import { TypeOptions } from './ItemTypeField';
import { A9_NOTE, day, estimateText, groupBy, isNotFound, itemDomId, today, useJumpToItem } from './util';
import { amazonUnread, camelUrlFor } from '@/lib/ingest/cleanUrl';
import { markGroupSeen } from '../NewGifts';

type Layout = 'member' | 'all';

/** One group in Gifts → Groups: By member (cards) or All items (sortable, filterable list), members and admin tools. */
export function GroupView({ id, jumpTo = null, onLeft }: { id: string; jumpTo?: string | null; onLeft: () => void }) {
  const gid = encodeURIComponent(id);
  const detail = useApi<GroupDetail>(`/api/groups/${gid}`);
  const items = useApi<MemberItem[]>(`/api/items?group=${gid}`);
  const asks = useApi<RevealAsk[]>('/api/reveals?asked');
  const me = useApi<Me>('/api/me');
  const [layout, setLayout] = useState<Layout>('member');
  const [inviting, setInviting] = useState(false);
  const { run, busy, error, dialog } = useAction();
  const g = detail.data;
  // v0.28: pending invitations of existing accounts (group admins only; the request is skipped for members)
  const pending = useApi<GroupInvitation[]>(g?.myRole === 'admin' ? `/api/groups/${gid}/invitations` : null);
  const reload = () => {
    void items.reload();
    void asks.reload();
  };
  useJumpToItem(jumpTo, !!detail.data && !!items.data);

  // v0.32: NEW tags hold for this whole visit (reloads after a grab would otherwise drop them); opening = seen
  const [newIds, setNewIds] = useState<ReadonlySet<string>>(() => new Set());
  const seen = useRef(false);
  useEffect(() => {
    const list = items.data;
    if (!list) return;
    const fresh = list.filter((i) => i.isNew).map((i) => i.id);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- merges each load's flags into this visit's set
    if (fresh.length) setNewIds((s) => new Set([...s, ...fresh]));
    if (!seen.current) {
      seen.current = true;
      markGroupSeen(id);
    }
  }, [items.data, id]);

  if (isNotFound(detail.error)) return <Empty>Not found.</Empty>;
  if (!g) return detail.error ? <Note error={detail.error} /> : <Loading />;
  const admin = g.myRole === 'admin';
  // new gifts first within each person's list (stable otherwise)
  const ordered = [...(items.data ?? [])].sort((a, b) => Number(newIds.has(b.id)) - Number(newIds.has(a.id)));
  const memberGroups = groupBy(ordered, (i) => i.owner.id);
  const firstUpcoming = memberGroups.find(([, rows]) => rows.some((i) => i.occasion && i.occasion.onDate.slice(0, 10) >= today()))?.[0];
  // Small groups start fully open; bigger ones open only the first member with an upcoming occasion.
  const defaultOpen = (ownerId: string) => (items.data?.length ?? 0) <= SMALL_GROUP || ownerId === firstUpcoming;
  const askCtx: AskCtx = { asks: asks.data ?? [], reload: () => void asks.reload() };

  return (
    <div className="stack">
      <div className="group-head">
        <div className="group-title">
          <Trunc as="h2" text={g.name} className="wl-title" />
          <span className="small dim nowrap">{g.members.length} {g.members.length === 1 ? 'member' : 'members'}</span>
        </div>
        <div className="seg" role="group" aria-label="Layout">
          <button type="button" className="btn btn-sm" aria-pressed={layout === 'member'} onClick={() => setLayout('member')}>By member</button>
          <button type="button" className="btn btn-sm" aria-pressed={layout === 'all'} onClick={() => setLayout('all')}>All items</button>
        </div>
        <div className="row group-actions">
          {admin && <button type="button" className="btn btn-sm btn-primary" onClick={() => setInviting(true)}>Invite</button>}
          <ConfirmButton confirm="Leave group" disabled={busy} onConfirm={() => void run(() => api(`/api/groups/${gid}/members/me`, { method: 'DELETE' })).then((ok) => ok && onLeft())}>
            Leave
          </ConfirmButton>
        </div>
      </div>
      <Note error={error} />
      {dialog}
      {inviting && <InviteDialog gid={gid} name={g.name} instanceAdmin={me.data?.role === 'admin'} onInvited={() => void pending.reload()} onClose={() => setInviting(false)} />}
      {layout === 'all' && <AllItems groupId={id} members={g.members} items={items.data} error={items.error} me={me.data} askCtx={askCtx} onChange={reload} newIds={newIds} />}
      <div className="grid-2">
        {layout === 'member' && (
        <Panel title="Wishlists">
          <p className="small dim">{A9_NOTE}</p>
          <Note error={items.error} />
          {items.loading && !items.data && <Loading />}
          {items.data?.length === 0 && <Empty>No one has shared anything to this group yet.</Empty>}
          <div className="stack">
            {memberGroups.map(([ownerId, rows]) => (
              <MemberSection key={ownerId} gid={id} ownerId={ownerId} rows={rows} defaultOpen={defaultOpen(ownerId)} jumpTo={jumpTo} askCtx={askCtx} onChange={reload} newIds={newIds} />
            ))}
          </div>
        </Panel>
        )}
        <div className="stack">
          <Panel title={`Members · ${g.members.length}`} actions={admin ? <button type="button" className="btn btn-sm" onClick={() => setInviting(true)}>Invite someone</button> : undefined}>
            {admin && g.members.length === 1 && !pending.data?.length && (
              <p className="note small" style={{ margin: '0 0 8px' }}>Just you so far. <button type="button" className="btn-link" onClick={() => setInviting(true)}>Invite family</button></p>
            )}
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
              {pending.data?.map((p) => (
                <li key={p.id} className="row-between">
                  <span className="grow" style={{ minWidth: 0 }}>
                    <Trunc as="strong" text={p.email} />
                    <span className="small dim">Invited {when(p.createdAt)}</span>
                  </span>
                  <ConfirmButton confirm="Cancel invitation" disabled={busy} onConfirm={() => void run(() => api(`/api/groups/${gid}/invitations/${encodeURIComponent(p.id)}`, { method: 'DELETE' })).then((ok) => { if (ok) void pending.reload(); })}>
                    Cancel
                  </ConfirmButton>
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
  return (
    <Panel title="Group settings">
      <form
        className="stack-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          const n = String(new FormData(e.currentTarget).get('name') ?? '').trim();
          if (await rename.run(() => api(`/api/groups/${gid}`, { method: 'PATCH', body: { name: n } }), 'Renamed.')) onChange();
        }}
      >
        <Field label="Group name" name="name" required maxLength={100} defaultValue={name} />
        <Note error={rename.error} ok={rename.ok} />
        <button className="btn btn-sm wl-self-start" disabled={rename.busy}>Rename</button>
        {rename.dialog}
      </form>
    </Panel>
  );
}

/**
 * v0.28 "Invite to <group>": (1) someone with an account, by exact email (instance admins pick from active users);
 * they get a notification to accept or decline. (2) Someone new: an invite link (uses + expiry), shown once.
 */
function InviteDialog({ gid, name, instanceAdmin, onInvited, onClose }: { gid: string; name: string; instanceAdmin: boolean; onInvited: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const people = useApi<InvitableUser[]>(instanceAdmin ? `/api/groups/${gid}/invitable` : null);
  const person = useAction();
  const link = useAction();
  const [result, setResult] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  return (
    <dialog ref={ref} className="form-dialog" aria-labelledby="invite-title" onClose={onClose}>
      <div className="stack">
        <div className="row-between" style={{ flexWrap: 'nowrap' }}>
          <h2 id="invite-title" className="wl-title trunc" title={`Invite to ${name}`} style={{ margin: 0 }}>Invite to {name}</h2>
          <button type="button" className="btn btn-sm" onClick={() => ref.current?.close()}>Close</button>
        </div>

        <section className="stack-sm" aria-labelledby="invite-person">
          <h3 id="invite-person" className="label" style={{ margin: 0 }}>Someone who already uses Pricekin</h3>
          <p className="small muted" style={{ margin: 0 }}>If they have a Pricekin account, they get an invitation to accept. We won&apos;t say whether they do.</p>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const form = e.currentTarget;
              const picked = String(f.get('userId') ?? '');
              const email = String(f.get('email') ?? '').trim();
              setResult(null);
              void person.run(async () => {
                await api<InviteUserResult>(`/api/groups/${gid}/invitations`, { method: 'POST', body: picked ? { userId: picked } : { email } });
                setResult(picked ? 'Invitation sent.' : `Sent to ${email}.`);
                form.reset();
                onInvited();
                void people.reload();
              });
            }}
          >
            {instanceAdmin && people.data && people.data.length > 0 ? (
              <>
                <label className="sr-only" htmlFor="invite-user">Person</label>
                <select id="invite-user" name="userId" className="select grow" required defaultValue="">
                  <option value="" disabled>Choose someone…</option>
                  {people.data.map((u) => <option key={u.id} value={u.id}>{u.displayName} ({u.email})</option>)}
                </select>
              </>
            ) : (
              <>
                <label className="sr-only" htmlFor="invite-email">Their email</label>
                <input id="invite-email" name="email" type="email" className="input grow" required autoComplete="off" placeholder="Their email address" />
              </>
            )}
            <button className="btn btn-primary" disabled={person.busy}>Send invitation</button>
          </form>
          {result && (
            <p role="status" className="note note-ok" style={{ margin: 0, overflowWrap: 'anywhere' }}>
              {result} If they have a Pricekin account, they&apos;ll get an invitation to accept. No account? Send them an invite link instead (below).
            </p>
          )}
          <Note error={person.error} />
          {person.dialog}
        </section>

        <section className="stack-sm" aria-labelledby="invite-link">
          <h3 id="invite-link" className="label" style={{ margin: 0 }}>Someone new</h3>
          <p className="small muted" style={{ margin: 0 }}>For people without an account. They sign up from the link and join once an admin approves the account. Anyone with the link can use it, so send it only to them.</p>
          {url ? (
            <>
              <Field label="Invite link (shown once)" name="invite" readOnly value={url} className="input mono" data-testid="invite-link" onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="btn btn-sm wl-self-start" onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </>
          ) : (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void link.run(async () => setUrl((await api<{ invite: InviteRow; url: string }>(`/api/groups/${gid}/invites`, { method: 'POST', body: { maxUses: Number(f.get('uses')), ttlDays: Number(f.get('days')) } })).url));
              }}
            >
              <label className="sr-only" htmlFor="invite-uses">Uses</label>
              <select id="invite-uses" name="uses" className="select" defaultValue="1">
                <option value="1">One person</option>
                <option value="3">Up to 3 people</option>
                <option value="10">Up to 10 people</option>
              </select>
              <label className="sr-only" htmlFor="invite-days">Expires</label>
              <select id="invite-days" name="days" className="select" defaultValue="7">
                <option value="1">Expires in 1 day</option>
                <option value="7">Expires in 7 days</option>
                <option value="14">Expires in 14 days</option>
              </select>
              <button className="btn" disabled={link.busy}>Create invite link</button>
            </form>
          )}
          <Note error={link.error} />
          {link.dialog}
        </section>
      </div>
    </dialog>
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

/** True when someone else's item can't be taken any more (reserved, bought, or a funded/bought group gift). */
const isTaken = (i: MemberItem) => (i.mode === 'solo' ? i.claim !== 'none' : i.funded !== 'open');

/**
 * The item's price and deal verdict, or a quiet hint for why there isn't one: an Amazon link Pricekin doesn't read
 * (v0.22: other store or currency, not a `/dp/` page) is "Price unavailable"; Amazon links add a history link.
 */
function PriceLine({ item, link = false, mine = false }: { item: Pick<OwnerItem, 'url' | 'product' | 'manualPrice'>; link?: boolean; mine?: boolean }) {
  if (item.product?.cents != null) return <span className="row ai-price"><span className="mono">{money(item.product.cents)}</span>{item.product.verdict !== 'unknown' && <VerdictBadge verdict={item.product.verdict} />}</span>;
  // v0.26: the owner's own estimate when nothing is tracked
  if (item.manualPrice) return <span className="small muted ai-hint">{estimateText(item.manualPrice, mine ? 'your' : "owner's")}</span>;
  const camel = item.url ? camelUrlFor(item.url) : null;
  const unread = !!item.url && amazonUnread(item.url, 'USD');
  const hint = !item.url ? 'No store link yet' : unread ? 'Price unavailable' : 'Checking price…';
  return <span className="small dim ai-hint">{hint}{link && camel && <> <ExtLink url={camel}>History ↗</ExtLink></>}</span>;
}

const SMALL_GROUP = 6;
const PAGE = 6;
const openKey = (gid: string) => `pk-members-open:${gid}`;

/** Per-group open/closed choices from sessionStorage (empty when unavailable). */
function readOpen(gid: string): Record<string, boolean> {
  try {
    return JSON.parse(sessionStorage.getItem(openKey(gid)) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

/**
 * One member's items in By member: a native `<details>` (keyboard accessible) whose header shows name, item count and
 * how many are still available (only other members' items reach here, A1). Shows the first 6, then "Show N more";
 * a `?item=` deep link opens the section and expands the list when the item is past the first 6.
 */
function MemberSection({ gid, ownerId, rows, defaultOpen, jumpTo, askCtx, onChange, newIds }: {
  gid: string; ownerId: string; rows: MemberItem[]; defaultOpen: boolean; jumpTo: string | null; askCtx: AskCtx; onChange: () => void; newIds: ReadonlySet<string>;
}) {
  const fresh = rows.filter((i) => newIds.has(i.id)).length;
  const at = jumpTo ? rows.findIndex((i) => i.id === jumpTo) : -1;
  const [open, setOpen] = useState(() => at >= 0 || (readOpen(gid)[ownerId] ?? defaultOpen));
  const [all, setAll] = useState(at >= PAGE);
  const name = rows[0]!.owner.displayName;
  const available = rows.filter((i) => !isTaken(i)).length;
  const shown = all ? rows : rows.slice(0, PAGE);
  return (
    <details
      className="member-sec"
      open={open}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        if (now === open) return;
        setOpen(now);
        try {
          sessionStorage.setItem(openKey(gid), JSON.stringify({ ...readOpen(gid), [ownerId]: now }));
        } catch { /* storage blocked: state stays in memory */ }
      }}
    >
      <summary aria-label={`${name}'s list: ${rows.length} ${rows.length === 1 ? 'item' : 'items'}, ${available} available${fresh ? `, ${fresh} new` : ''}`}>
        <Trunc as="h3" text={name} className="grow wl-title" />
        <span className="small dim member-count">
          {rows.length} {rows.length === 1 ? 'item' : 'items'} · {available} available{fresh > 0 && <> · <span className="new-pill">{fresh} new</span></>}
        </span>
      </summary>
      <div className="stack-sm">
        <ul className="list">
          {shown.map((i) => <li key={i.id}><MemberItemCard item={i} askCtx={askCtx} onChange={onChange} isNew={newIds.has(i.id)} /></li>)}
        </ul>
        {rows.length > PAGE && (
          <button type="button" className="btn btn-sm wl-self-start" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show ${rows.length - PAGE} more`}
          </button>
        )}
      </div>
    </details>
  );
}

const CLAIM = { none: 'Available', reserved: 'Reserved', bought: 'Bought' } as const;
const FUNDED = { open: 'Open', funded: 'Funded', bought: 'Bought' } as const;

type AskCtx = { asks: RevealAsk[]; reload: () => void };

/**
 * v0.16 A2: ask the solo grabber of a reserved item who's getting it. Only the asker ever sees the answer,
 * and a decline reads exactly like no answer yet.
 */
function AskButton({ item, ctx }: { item: MemberItem; ctx: AskCtx }) {
  const { run, busy, error, dialog } = useAction();
  if (item.mode !== 'solo' || item.viewer !== 'member' || item.claim === 'none') return null;
  const ask = ctx.asks.find((a) => a.itemId === item.id);
  const limited = error instanceof ApiFailure && error.code === 'rate_limited';
  if (ask) {
    return ask.revealed
      ? <span className="small wl-asked"><Trunc text={`${ask.revealed.displayName} is getting this`} /></span>
      : <span className="small dim wl-asked">You asked {when(ask.createdAt)}. No answer yet.</span>;
  }
  return (
    <span className="stack-sm wl-self-start">
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(() => api(`/api/items/${encodeURIComponent(item.id)}/reveal`, { method: 'POST' })).then((ok) => ok && ctx.reload())}>
        Ask who&apos;s getting it
      </button>
      {limited ? <span role="status" className="small dim">You can ask about an item once every 30 days.</span> : <Note error={error} />}
      {dialog}
    </span>
  );
}

const STATUS_LABEL: Record<RowStatus, string> = {
  mine: 'Your item', available: 'Available', reserved: 'Reserved', bought: 'Bought', group_open: 'Group gift · open', group_funded: 'Group gift · funded', group_bought: 'Group gift · bought',
};
const STATUS_CLASS: Partial<Record<RowStatus, string>> = { available: 'claim-none', reserved: 'claim-reserved', bought: 'claim-bought', group_open: 'claim-open', group_funded: 'claim-funded', group_bought: 'claim-bought' };

/** Gifts → Groups → All items: every item shared to the group, yours included (with no claim status, A1). */
function AllItems({ groupId, members, items, error, me, askCtx, onChange, newIds }: {
  groupId: string; members: GroupDetail['members']; items: MemberItem[] | undefined; error: unknown; me: Me | undefined; askCtx: AskCtx; onChange: () => void;
  newIds: ReadonlySet<string>;
}) {
  const own = useApi<OwnerItem[]>('/api/items?owner=me');
  const occ = useApi<Occasion[]>('/api/occasions');
  const [sort, setSort] = useState<SortKey>('due');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [member, setMember] = useState<string | null>(null);
  const [type, setType] = useState<ItemType | 'none' | null>(null);
  const [budget, setBudget] = useState({ min: '', max: '' });
  const ownRows: GroupRow[] = (own.data ?? []).filter((i) => i.status === 'active' && i.groupIds.includes(groupId)).map((item) => ({ mine: true, item, ownerName: me?.displayName ?? 'You' }));
  const ownDue = new Map((own.data ?? []).flatMap((i) => {
    const o = occ.data?.find((x) => x.id === i.occasionId);
    return o ? [[i.id, o.onDate.slice(0, 10)] as [string, string]] : [];
  }));
  const all: GroupRow[] = [...(items ?? []).map((item): GroupRow => ({ mine: false, item })), ...ownRows];
  const rows = sortRows(
    filterRows(all, { status, memberId: member, type, budget: { minCents: budget.min ? toCents(budget.min) : null, maxCents: budget.max ? toCents(budget.max) : null } }),
    sort,
    ownDue,
  );

  return (
    <Panel title={`All items · ${rows.length}`}>
      <div className="stack">
        <div className="row gifts-filters">
          <div className="field">
            <label className="label" htmlFor="all-sort">Sort</label>
            <select id="all-sort" className="select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="all-status">Status</label>
            <select id="all-status" className="select" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
              <option value="all">Any status</option>
              <option value="available">Available</option>
              <option value="reserved">Reserved</option>
              <option value="group_open">Group gift open</option>
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="all-member">Member</label>
            <select id="all-member" className="select" value={member ?? ''} onChange={(e) => setMember(e.target.value || null)}>
              <option value="">Everyone</option>
              {members.map((m) => <option key={m.userId} value={m.userId === me?.id ? 'me' : m.userId}>{m.userId === me?.id ? `${m.displayName} (you)` : m.displayName}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="all-type">Item type</label>
            <select id="all-type" className="select" value={type ?? ''} onChange={(e) => setType((e.target.value || null) as ItemType | 'none' | null)}>
              <option value="">All types</option>
              <option value="none">Other / untyped</option>
              <TypeOptions />
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="all-min">Budget from</label>
            <input id="all-min" className="input mono" inputMode="decimal" placeholder="0" value={budget.min} onChange={(e) => setBudget({ ...budget, min: e.target.value })} />
          </div>
          <div className="field">
            <label className="label" htmlFor="all-max">Budget to</label>
            <input id="all-max" className="input mono" inputMode="decimal" placeholder="Any" value={budget.max} onChange={(e) => setBudget({ ...budget, max: e.target.value })} />
          </div>
        </div>
        <p className="small dim">{A9_NOTE}</p>
        <Note error={error} />
        {items && rows.length === 0 && <Empty>Nothing matches these filters.</Empty>}
        {rows.length > 0 && (
          <table className="all-items">
            <thead>
              <tr>
                <th scope="col"><span className="sr-only">Image</span></th>
                <th scope="col">Item</th>
                <th scope="col">Member</th>
                <th scope="col">Price</th>
                <th scope="col">Due</th>
                <th scope="col">Status</th>
                <th scope="col"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => <AllItemsRow key={r.item.id} r={r} due={r.mine ? (ownDue.get(r.item.id) ?? null) : (r.item.occasion?.onDate ?? null)} askCtx={askCtx} onChange={onChange} isNew={!r.mine && newIds.has(r.item.id)} />)}
            </tbody>
          </table>
        )}
      </div>
    </Panel>
  );
}

function AllItemsRow({ r, due, askCtx, onChange, isNew }: { r: GroupRow; due: string | null; askCtx: AskCtx; onChange: () => void; isNew: boolean }) {
  const s = rowStatus(r);
  const i = r.item;
  return (
    <tr id={itemDomId(i.id)} aria-label={isNew ? `New: ${i.title}` : i.title} className={[!r.mine && isTaken(r.item) ? 'is-taken' : '', isNew ? 'is-new' : ''].join(' ').trim() || undefined}>
      <td className="ai-img"><ProductImage imageId={i.product?.imageId} size={72} /></td>
      <td data-label="Item" className="ai-title">
        {isNew && <><span className="new-pill">New</span>{' '}</>}
        {i.productId ? <Link prefetch={false} href={`/products/${encodeURIComponent(i.productId)}`}><Trunc text={i.title} /></Link> : <Trunc text={i.title} />}
      </td>
      <td data-label="Member"><Trunc text={r.mine ? `${r.ownerName} (you)` : r.item.owner.displayName} /></td>
      <td data-label="Price">
        <PriceLine item={i} link mine={r.mine} />
      </td>
      <td data-label="Due" className="mono">{due ? day(due) : '—'}</td>
      <td data-label="Status">{s === 'mine' ? <span className="badge">Your item</span> : <span className={`badge claim ${STATUS_CLASS[s] ?? ''}`}>{STATUS_LABEL[s]}</span>}</td>
      <td data-label="Action" className="ai-action">{r.mine ? <span className="small dim">—</span> : <RowAction item={r.item} askCtx={askCtx} onChange={onChange} />}</td>
    </tr>
  );
}

/** The one thing to do on a row: get it, start or join a group gift, ask who's getting it, or see your own grab. */
function RowAction({ item, askCtx, onChange }: { item: MemberItem; askCtx: AskCtx; onChange: () => void }) {
  const { run, busy, error, dialog } = useAction();
  const [chip, setChip] = useState(false);
  const post = (body: unknown) =>
    void run(async () => {
      try {
        await api(`/api/items/${encodeURIComponent(item.id)}/grab`, { method: 'POST', body });
      } catch (e) {
        if (e instanceof ApiFailure && e.code === 'claim_changed') onChange();
        throw e;
      }
    }).then((ok) => ok && onChange());
  const p = `ai-${item.id}`;
  let body: ReactNode;
  if (item.viewer === 'grabber' || item.viewer === 'contributor') body = <Link prefetch={false} href="/gifts?view=shopping" className="small">Yours · Shopping</Link>;
  else if (item.mode === 'solo' && item.claim === 'none') {
    body = (
      <GoalForm p={p} busy={busy} open="Start a group gift" submit="Start group gift" onSubmit={(b) => post({ intent: 'start_group', ...b })}>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post({ intent: 'solo' })}>I&apos;ll get it</button>
      </GoalForm>
    );
  } else if (item.mode === 'group' && item.funded !== 'bought') {
    body = chip ? (
      <form className="row wl-chip" onSubmit={(e) => { e.preventDefault(); post({ intent: 'join_group', amountCents: toCents(String(new FormData(e.currentTarget).get('amount') ?? '')) }); }}>
        <Field id={`${p}-amount`} label="Amount (optional)" name="amount" type="number" min="0" step="0.01" inputMode="decimal" className="input mono" />
        <button className="btn btn-sm" disabled={busy}>Chip in</button>
        <button type="button" className="btn btn-sm" onClick={() => setChip(false)}>Cancel</button>
      </form>
    ) : <button type="button" className="btn btn-sm" onClick={() => setChip(true)}>Chip in</button>;
  } else body = <AskButton item={item} ctx={askCtx} />;
  return (
    <div className="stack-sm">
      {body}
      <Note error={error} />
      {dialog}
    </div>
  );
}

/** One item exactly as the view matrix allows (contract, Anonymity). */
function MemberItemCard({ item, askCtx, onChange, isNew = false }: { item: MemberItem; askCtx: AskCtx; onChange: () => void; isNew?: boolean }) {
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
    <article id={itemDomId(item.id)} className={`wl-item${isTaken(item) ? ' is-taken' : ''}${isNew ? ' is-new' : ''}`} aria-label={isNew ? `New: ${item.title}` : item.title}>
      <div className="row-between">
        <ProductImage imageId={item.product?.imageId} size={96} />
        <Trunc as="strong" text={item.title} className="grow" />
        {item.mode === 'solo'
          ? <span className={`badge claim claim-${item.claim}`}>{CLAIM[item.claim]}</span>
          : <span className={`badge claim claim-${item.funded}`}>{FUNDED[item.funded]}</span>}
      </div>
      <p className="small muted wl-meta">
        {isNew && <><span className="new-pill">New</span>{' '}</>}
        <span className="mono">Priority {item.priority}/5</span>
        {item.mode === 'group' && <span> · Group gift{item.targetCents !== null && <> · target <span className="mono">{money(item.targetCents)}</span></>}</span>}
      </p>
      {item.notes && <p className="small muted">{item.notes}</p>}
      <div className="row small">
        <PriceLine item={item} />
        {item.occasion && <Trunc className="dim" text={`For ${item.occasion.name} · ${day(item.occasion.onDate)}`} />}
        {item.url && <ExtLink url={item.url}>Store link ↗</ExtLink>}
        {item.productId && <Link prefetch={false} href={`/products/${encodeURIComponent(item.productId)}`}>Price history</Link>}
      </div>
      <AmazonNote url={item.url} />
      <AskButton item={item} ctx={askCtx} />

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
