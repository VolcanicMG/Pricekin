'use client';
import Link from 'next/link';
import type { Group } from '@/lib/types';
import { api, useApi } from '../api';
import { Field, Note, useAction } from '../forms';
import { Empty, Panel, Trunc } from '../ui';

export function Groups() {
  const groups = useApi<Group[]>('/api/groups');
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <div className="stack">
      <h1>Groups</h1>
      <div className="grid-2">
        <Panel title="My groups">
          <Note error={groups.error} />
          {groups.loading && !groups.data && <p className="dim">Loading…</p>}
          {groups.data?.length === 0 && <Empty>No groups yet. Create one, or open an invite link someone sent you.</Empty>}
          <ul className="list">
            {groups.data?.map((g) => (
              <li key={g.id}>
                <Link prefetch={false} href={`/groups/${encodeURIComponent(g.id)}`} className="card-link wl-card">
                  <Trunc as="strong" text={g.name} />
                  <span className="small dim mono">{g.memberCount} {g.memberCount === 1 ? 'member' : 'members'} · {g.myRole === 'admin' ? 'Admin' : 'Member'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="New group" focal>
          <form
            className="stack-sm"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const name = String(new FormData(form).get('name') ?? '').trim();
              if (await run(() => api<Group>('/api/groups', { method: 'POST', body: { name } }), 'Group created.')) {
                form.reset();
                void groups.reload();
              }
            }}
          >
            <Field label="Group name" name="name" required maxLength={120} />
            <Note error={error} ok={ok} />
            <button className="btn btn-primary" disabled={busy}>Create group</button>
            {dialog}
          </form>
        </Panel>
      </div>
    </div>
  );
}
