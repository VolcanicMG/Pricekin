'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Group, MyGroupInvitation } from '@/lib/types';
import { api, ApiFailure, useApi, when } from '../api';
import { Note, useAction } from '../forms';
import { Loading, Panel, Trunc } from '../ui';
import { GroupView } from './GroupView';
import { useNewGifts } from '../NewGifts';

/**
 * Gifts → Groups: one header row (group picker sized to its content + New group), invitations waiting for you,
 * then the selected group (`?group=`). No groups: a "Create your first group" call to action.
 */
export function GroupsHub({ initial, jumpTo }: { initial: string | null; jumpTo: string | null }) {
  const groups = useApi<Group[]>('/api/groups');
  const fresh = useNewGifts();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const list = groups.data ?? [];
  const selected = list.find((g) => g.id === initial)?.id ?? list[0]?.id ?? null;
  const pick = (id: string) => router.replace(`/gifts?view=groups&group=${encodeURIComponent(id)}`, { scroll: false });
  const created = (g: Group) => {
    setCreating(false);
    setNotice(`Created ${g.name}.`);
    void groups.reload();
    pick(g.id);
  };
  const joined = (groupId: string, name: string) => {
    setNotice(`You joined ${name}.`);
    void groups.reload();
    pick(groupId);
  };

  return (
    <div className="stack">
      <Invitations onJoined={joined} />
      <Note error={groups.error} />
      {groups.loading && !groups.data && <Loading />}
      {groups.data?.length === 0 ? (
        <Panel title="Create your first group" focal>
          <div className="stack-sm">
            <p className="muted" style={{ margin: 0 }}>A group is the people you swap gifts with: family, friends, a team. Share your wishlist with it and see theirs.</p>
            <NewGroup onCreated={created} />
            <p className="small dim" style={{ margin: 0 }}>Got an invite link instead? Open it and you&apos;ll join that group.</p>
          </div>
        </Panel>
      ) : list.length > 0 && (
        <div className="groups-bar">
          <label className="label" htmlFor="group-pick">Group</label>
          <select id="group-pick" className="select groups-pick" value={selected ?? ''} onChange={(e) => { setNotice(null); pick(e.target.value); }}>
            {list.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} · {g.memberCount} {g.memberCount === 1 ? 'member' : 'members'}{fresh.byGroup[g.id] ? ` · ${fresh.byGroup[g.id]} new` : ''}
              </option>
            ))}
          </select>
          {!creating && <button type="button" className="btn" onClick={() => { setNotice(null); setCreating(true); }}>New group</button>}
        </div>
      )}
      {creating && <NewGroup onCreated={created} onCancel={() => setCreating(false)} />}
      <Note ok={notice} />
      {selected && <GroupView key={selected} id={selected} jumpTo={jumpTo} onLeft={() => { void groups.reload(); router.replace('/gifts?view=groups'); }} />}
    </div>
  );
}

/** Name + Create (+ Cancel) on one row; the parent closes it and announces success. */
function NewGroup({ onCreated, onCancel }: { onCreated: (g: Group) => void; onCancel?: () => void }) {
  const { run, busy, error, dialog } = useAction();
  return (
    <form
      className="inline-form"
      aria-label="New group"
      onSubmit={async (e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
        let g: Group | undefined;
        if (await run(async () => { g = await api<Group>('/api/groups', { method: 'POST', body: { name } }); }) && g) onCreated(g);
      }}
    >
      <label className="sr-only" htmlFor="new-group-name">Group name</label>
      <input id="new-group-name" className="input grow" name="name" required maxLength={100} placeholder="Group name, e.g. Family" autoFocus={!!onCancel} />
      <button className="btn btn-primary" disabled={busy}>Create group</button>
      {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
      <div className="inline-form-note"><Note error={error} /></div>
      {dialog}
    </form>
  );
}

/** v0.28: group invitations waiting for you (also in Notifications); hidden when there are none. */
function Invitations({ onJoined }: { onJoined: (groupId: string, name: string) => void }) {
  const inv = useApi<MyGroupInvitation[]>('/api/group-invitations');
  const { run, busy, error, dialog } = useAction();
  if (!inv.data?.length) return null;
  const answer = (i: MyGroupInvitation, a: 'accept' | 'decline') =>
    void run(async () => {
      try {
        await api(`/api/group-invitations/${encodeURIComponent(i.id)}`, { method: 'POST', body: { answer: a } });
      } catch (e) {
        if (!(e instanceof ApiFailure && e.status === 404)) throw e;
        // withdrawn meanwhile: drop it and say so
        inv.setData((d) => d?.filter((x) => x.id !== i.id));
        throw new ApiFailure('conflict', 'This invitation is no longer available.', 404);
      }
      inv.setData((d) => d?.filter((x) => x.id !== i.id));
      if (a === 'accept') onJoined(i.group.id, i.group.name);
    });
  return (
    <Panel title="Group invitations" focal>
      <ul className="list">
        {inv.data.map((i) => (
          <li key={i.id} className="row-between">
            <span className="grow" style={{ minWidth: 0 }}>
              <Trunc as="strong" text={i.group.name} />
              <span className="small dim">From {i.invitedBy.displayName} · {when(i.createdAt)}</span>
            </span>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => answer(i, 'accept')}>Accept</button>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => answer(i, 'decline')}>Decline</button>
            </span>
          </li>
        ))}
      </ul>
      <Note error={error} />
      {dialog}
    </Panel>
  );
}
