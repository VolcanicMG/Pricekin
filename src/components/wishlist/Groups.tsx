'use client';
import { useRouter } from 'next/navigation';
import type { Group } from '@/lib/types';
import { api, useApi } from '../api';
import { Field, Note, useAction } from '../forms';
import { Empty, Panel } from '../ui';
import { GroupView } from './GroupView';

/** Gifts → Groups: pick a group (remembered in `?group=`), then its By member / All items layouts. */
export function GroupsHub({ initial, jumpTo }: { initial: string | null; jumpTo: string | null }) {
  const groups = useApi<Group[]>('/api/groups');
  const router = useRouter();
  const list = groups.data ?? [];
  const selected = list.find((g) => g.id === initial)?.id ?? list[0]?.id ?? null;
  const pick = (id: string) => router.replace(`/gifts?view=groups&group=${encodeURIComponent(id)}`, { scroll: false });

  return (
    <div className="stack">
      <div className="row gifts-picker">
        {list.length > 0 && (
          <div className="field grow">
            <label className="label" htmlFor="group-pick">Group</label>
            <select id="group-pick" className="select" value={selected ?? ''} onChange={(e) => pick(e.target.value)}>
              {list.map((g) => <option key={g.id} value={g.id}>{g.name} · {g.memberCount} {g.memberCount === 1 ? 'member' : 'members'}</option>)}
            </select>
          </div>
        )}
        <details className="gifts-new">
          <summary className="btn btn-sm">New group</summary>
          <NewGroup onCreated={(g) => { void groups.reload(); pick(g.id); }} />
        </details>
      </div>
      <Note error={groups.error} />
      {groups.loading && !groups.data && <p className="dim">Loading…</p>}
      {groups.data?.length === 0 && (
        <Panel title="No groups yet" focal>
          <Empty>Create one with New group, or open an invite link someone sent you.</Empty>
        </Panel>
      )}
      {selected && <GroupView key={selected} id={selected} jumpTo={jumpTo} onLeft={() => { void groups.reload(); router.replace('/gifts?view=groups'); }} />}
    </div>
  );
}

function NewGroup({ onCreated }: { onCreated: (g: Group) => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <form
      className="stack-sm panel gifts-new-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const name = String(new FormData(form).get('name') ?? '').trim();
        let g: Group | undefined;
        if (await run(async () => { g = await api<Group>('/api/groups', { method: 'POST', body: { name } }); }, 'Group created.')) {
          form.reset();
          if (g) onCreated(g);
        }
      }}
    >
      <Field label="Group name" name="name" required maxLength={120} />
      <Note error={error} ok={ok} />
      <button className="btn btn-primary wl-self-start" title="Create group" disabled={busy}>Create group</button>
      {dialog}
    </form>
  );
}
