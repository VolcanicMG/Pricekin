'use client';
import { useState } from 'react';
import type { InviteRow } from '@/lib/types';
import { api, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, Panel, Trunc } from '../ui';
import { ShownOnce } from '../auth/CopyButton';

/** Admin invites: mint (URL shown once), list, revoke. */
export function Invites() {
  const list = useApi<InviteRow[]>('/api/admin/invites');
  const { run, busy, error, ok, dialog } = useAction();
  const [minted, setMinted] = useState<string | null>(null);

  return (
    <div className="stack">
      <Panel title="New account invite">
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            const email = String(f.get('email') ?? '').trim();
            const password = String(f.get('invitePassword') ?? '');
            void run(async () => {
              const r = await api<{ invite: InviteRow; url: string }>('/api/admin/invites', {
                method: 'POST',
                body: { ...(email ? { email } : {}), maxUses: Number(f.get('maxUses')), ttlDays: Number(f.get('expiresDays')), password },
              });
              setMinted(r.url);
              form.reset();
              await list.reload();
            });
          }}
        >
          <Field label="Email (optional)" name="email" type="email" autoComplete="off" hint="Only this address can use it, if set." />
          <Field label="Invite password" name="invitePassword" autoComplete="off" required minLength={8} maxLength={128} spellCheck={false} hint="People type this before they can sign up. Send it separately from the link; it's stored hashed and can't be shown again." />
          <div className="pk-2col">
            <Field label="Max uses" name="maxUses" type="number" min={1} max={25} defaultValue={1} required className="input mono" />
            <Field label="Expires in (days)" name="expiresDays" type="number" min={1} max={14} defaultValue={7} required className="input mono" />
          </div>
          <Note error={error} ok={ok} />
          <div><button className="btn btn-primary" disabled={busy}>Create invite</button></div>
          {minted && <ShownOnce value={minted} what="invite link" />}
        </form>
      </Panel>
      <Panel title="Invites">
        <Note error={list.error} retry={list.reload} />
        {list.data?.length === 0 && <Empty>No invites yet.</Empty>}
        <ul className="list">
          {list.data?.map((i) => {
            const expired = new Date(i.expiresAt) < new Date();
            return (
              <li key={i.id} className="row-between">
                <div className="grow stack-sm" style={{ gap: 2 }}>
                  <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    <span className="badge" style={{ flex: 'none' }}>{i.kind}</span>
                    <Trunc text={i.kind === 'group' ? (i.groupName ?? 'Group') : (i.email ?? 'Anyone with the link')} className={i.email && i.kind !== 'group' ? 'mono small' : ''} />
                  </div>
                  <span className="small dim">
                    <span className="mono">{i.uses}/{i.maxUses}</span> uses · {expired ? 'expired' : 'expires'} {when(i.expiresAt)} · by {i.createdBy.displayName}
                  </span>
                </div>
                {i.revokedAt ? (
                  <span className="badge badge-wait">revoked</span>
                ) : expired ? (
                  <span className="badge badge-unknown">expired</span>
                ) : (
                  <ConfirmButton confirm="Revoke" onConfirm={() => run(async () => { await api(`/api/admin/invites/${encodeURIComponent(i.id)}`, { method: 'DELETE' }); await list.reload(); }, 'Revoked.')}>
                    Revoke
                  </ConfirmButton>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
      {dialog}
    </div>
  );
}
