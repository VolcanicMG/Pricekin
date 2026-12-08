'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { Notification as Notif, VapidKey } from '@/lib/types';
import { api, ApiFailure, money, useApi, when } from '../api';
import { Note, useAction } from '../forms';
import { Empty, Loading, Panel } from '../ui';

const inDays = (d: number) => (d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);

export function Notifications() {
  const notifs = useApi<Notif[]>('/api/notifications');
  const unread = (notifs.data ?? []).filter((n) => !n.readAt).length;
  const marked = useRef(false);

  // Opening the page reads them: mark exactly what was shown (anything arriving meanwhile stays unread). The dots
  // stay for this visit so the new ones are still easy to spot; the bell clears at once.
  useEffect(() => {
    const list = notifs.data;
    if (!list || marked.current) return;
    marked.current = true;
    const ids = list.filter((n) => !n.readAt).map((n) => n.id);
    if (!ids.length) return;
    // the list is the newest 100: at the cap, older unread ones would keep the bell lit forever
    void api('/api/notifications/read', { method: 'POST', body: list.length >= 100 ? { all: true } : { ids } }).catch(() => {});
  }, [notifs.data]);

  return (
    <div className="stack">
      <h1 style={{ margin: 0 }}>Notifications</h1>
      <div className="grid-2">
        <Panel title={unread ? `Inbox · ${unread} unread` : 'Inbox'}>
          <Note error={notifs.error} />
          {notifs.loading && !notifs.data && <Loading />}
          {notifs.data?.length === 0 && <Empty>Nothing yet.</Empty>}
          <ul className="list">
            {notifs.data?.map((n) => (
              <li key={n.id} className="row wl-notif">
                <span className={`dot ${n.readAt ? 'wl-read' : 'wl-unread'}`} aria-hidden />
                <span className="grow">
                  {!n.readAt && <span className="sr-only">Unread: </span>}
                  <Body n={n} />
                  <span className="small dim">{when(n.createdAt, true)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
        <PushPanel />
      </div>
    </div>
  );
}

function Body({ n }: { n: Notif }) {
  switch (n.kind) {
    case 'price_drop': {
      const p = n.payload;
      return (
        <span className="stack-sm wl-gap0">
          <Link prefetch={false} href={`/products/${encodeURIComponent(p.productId)}`}><strong>{p.title}</strong></Link>
          <span className="small">
            Price drop at <span className="mono">{p.retailer}</span>: {p.previousCents !== null && <><s className="mono dim">{money(p.previousCents)}</s> → </>}
            <span className="mono">{money(p.cents)}</span>
          </span>
        </span>
      );
    }
    case 'item_removed':
      return <span>Something you were getting was removed: <Link prefetch={false} href="/gifts?view=shopping"><strong>{n.payload.title}</strong></Link></span>;
    case 'item_unshared':
      return <span>Something you were getting is no longer shared with you: <Link prefetch={false} href="/gifts?view=shopping"><strong>{n.payload.title}</strong></Link></span>;
    case 'reveal_requested':
      return <RevealAnswer n={n} />;
    case 'reveal_answered':
      return <span>You have an answer about who&apos;s getting <strong>{n.payload.title}</strong>. <Link prefetch={false} href="/gifts?view=groups">See it in Groups</Link></span>;
    case 'occasion_past':
      return <span><strong>{n.payload.name}</strong> has passed. <Link prefetch={false} href="/gifts?view=mine">Re-list items?</Link></span>;
    case 'member_joined':
      return <span><strong>{n.payload.member.displayName}</strong> joined <Link prefetch={false} href={`/gifts?view=groups&group=${encodeURIComponent(n.payload.groupId)}`}>{n.payload.groupName}</Link></span>;
    case 'approval_needed':
      return <span><strong>{n.payload.displayName}</strong> ({n.payload.email}) is waiting for approval. <Link prefetch={false} href="/admin/users">Review</Link></span>;
    case 'group_invited':
      return <GroupInviteAnswer n={n} />;
    case 'occasion_soon':
      return <span><strong>{n.payload.name}</strong> is {inDays(n.payload.days)}. <Link prefetch={false} href="/gifts?view=mine">Is your wishlist up to date?</Link></span>;
    case 'item_added': {
      const p = n.payload;
      const href = `/gifts?view=groups&group=${encodeURIComponent(p.groupId)}&item=${encodeURIComponent(p.itemId)}`;
      return (
        <span>
          <strong>{p.owner.displayName}</strong> added <Link prefetch={false} href={href}><strong>{p.title}</strong></Link> to their list in {p.groupName}.
        </span>
      );
    }
    case 'gift_reminder': {
      const p = n.payload;
      return (
        <span>
          <strong>{p.owner.displayName}</strong>&apos;s {p.name} is {inDays(p.days)}: {p.available} gift{p.available === 1 ? '' : 's'} on their list still open.{' '}
          <Link prefetch={false} href="/gifts?view=groups">See their list</Link>
        </span>
      );
    }
    case 'invite_minted':
      return (
        <span>
          <strong>{n.payload.mintedBy.displayName}</strong> created an account invite ({n.payload.maxUses} use{n.payload.maxUses === 1 ? '' : 's'}{n.payload.emailBound ? ', one email only' : ''}, expires {when(n.payload.expiresAt)}). Not expected? <Link prefetch={false} href="/admin/invites">Revoke it in Invites</Link>
        </span>
      );
  }
}

/** v0.28: a group admin invited you; accept (join) or decline right here. A withdrawn invitation (404) says so instead of erroring. */
function GroupInviteAnswer({ n }: { n: Extract<Notif, { kind: 'group_invited' }> }) {
  const [done, setDone] = useState<'accept' | 'decline' | 'gone' | null>(null);
  const { run, busy, error, dialog } = useAction();
  const post = (answer: 'accept' | 'decline') =>
    void run(async () => {
      try {
        await api(`/api/group-invitations/${encodeURIComponent(n.payload.invitationId)}`, { method: 'POST', body: { answer } });
        setDone(answer);
      } catch (e) {
        if (e instanceof ApiFailure && e.status === 404) setDone('gone');
        else throw e;
      }
    });
  return (
    <span className="stack-sm wl-gap0">
      <span><strong>{n.payload.invitedBy.displayName}</strong> invited you to join <strong>{n.payload.groupName}</strong>.</span>
      {done ? (
        <span className="small muted">
          {done === 'accept' ? <>You joined. <Link prefetch={false} href={`/gifts?view=groups&group=${encodeURIComponent(n.payload.groupId)}`}>Open the group</Link></> : done === 'gone' ? 'This invitation is no longer available.' : 'Declined.'}
        </span>
      ) : (
        <span className="row">
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => post('accept')}>Accept</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('decline')}>Decline</button>
        </span>
      )}
      <Note error={error} />
      {dialog}
    </span>
  );
}

/** v0.16 A2: a fellow member asked who's getting something you reserved; answer right here. */
function RevealAnswer({ n }: { n: Extract<Notif, { kind: 'reveal_requested' }> }) {
  const [answer, setAnswer] = useState<'accepted' | 'declined' | null>(null);
  const { run, busy, error, dialog } = useAction();
  const post = (a: 'accepted' | 'declined') =>
    void run(() => api(`/api/reveals/${encodeURIComponent(n.payload.requestId)}/answer`, { method: 'POST', body: { answer: a } })).then((ok) => ok && setAnswer(a));
  return (
    <span className="stack-sm wl-gap0">
      <span><strong>{n.payload.asker?.displayName ?? 'A group member'}</strong> asked who&apos;s getting <strong>{n.payload.title}</strong>. Only they would see your name.</span>
      {answer ? (
        <span className="small muted">{answer === 'accepted' ? 'You told them.' : "You declined. They aren't told."} Change it in <Link prefetch={false} href="/gifts?view=shopping">Shopping</Link>.</span>
      ) : (
        <span className="row">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('accepted')}>Accept</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('declined')}>Decline</button>
        </span>
      )}
      <Note error={error} />
      {dialog}
    </span>
  );
}

/** base64url → bytes, for `applicationServerKey`. */
function b64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

type PushState = 'checking' | 'unsupported' | 'denied' | 'on' | 'off';

/** N1 opt-in. The service worker (public/sw.js) shows the pushes. */
function PushPanel() {
  const [state, setState] = useState<PushState>('checking');
  const { run, busy, error, dialog } = useAction();
  useEffect(() => {
    void (async (): Promise<PushState> => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
      if (Notification.permission === 'denied') return 'denied';
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      return sub ? 'on' : 'off';
    })().then(setState);
  }, []);

  const enable = () =>
    void run(async () => {
      const { publicKey } = await api<VapidKey>('/api/notifications/vapid-key');
      const reg = await navigator.serviceWorker.ready;
      let sub: PushSubscription;
      try {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64url(publicKey) });
      } catch (e) {
        if (Notification.permission === 'denied') return setState('denied');
        throw e;
      }
      const { endpoint, keys } = sub.toJSON();
      try {
        await api('/api/notifications/push-subscribe', { method: 'POST', body: { endpoint, keys } });
      } catch (e) {
        await sub.unsubscribe().catch(() => {});
        // 10-device cap (N1): the 11th subscription is a 409.
        if (e instanceof ApiFailure && e.code === 'conflict') throw new ApiFailure('conflict', 'Too many devices have push turned on. Turn it off on another device first.', 409);
        throw e;
      }
      setState('on');
    });
  const disable = () =>
    void run(async () => {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) {
        await api('/api/notifications/push-subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } });
        await sub.unsubscribe();
      }
      setState('off');
    });

  return (
    <Panel title="Push notifications">
      <div className="stack-sm small">
        {state === 'checking' && <p className="dim">Checking…</p>}
        {state === 'unsupported' && <p className="muted">This browser doesn&apos;t support push notifications.</p>}
        {state === 'denied' && <p className="muted">Notifications are blocked for this site. Allow them in your browser&apos;s site settings, then reload.</p>}
        {state === 'off' && (
          <>
            <p className="muted">Get price drops and reveal requests on this device.</p>
            <button type="button" className="btn btn-sm wl-self-start" disabled={busy} onClick={enable}>Turn on</button>
          </>
        )}
        {state === 'on' && (
          <>
            <p className="muted">On for this device.</p>
            <button type="button" className="btn btn-sm wl-self-start" disabled={busy} onClick={disable}>Turn off</button>
          </>
        )}
        <Note error={error} />
        {dialog}
      </div>
    </Panel>
  );
}
