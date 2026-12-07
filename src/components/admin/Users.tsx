'use client';
import { useEffect, useRef, useState } from 'react';
import type { AdminUserRow, UserStatus } from '@/lib/types';
import { api, lastAdmin, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, Panel, Trunc } from '../ui';
import { ShownOnce } from '../auth/CopyButton';

const STATUS_BADGE: Record<UserStatus, string> = { active: 'badge-buy', pending: 'badge-fair', suspended: 'badge-wait', deleted: 'badge-unknown' };

/** Admin users: approve/reject pending, suspend/reactivate, delete (suspended only, v0.29), role, reset link. */
export function Users() {
  const list = useApi<AdminUserRow[]>('/api/admin/users');
  const { run, busy, error, ok, dialog } = useAction();
  const [reset, setReset] = useState<{ id: string; url: string } | null>(null);
  const [deleting, setDeleting] = useState<AdminUserRow | null>(null);

  const patch = (u: AdminUserRow, body: { status?: UserStatus; role?: AdminUserRow['role'] }, okText: string) =>
    run(async () => {
      await api(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'PATCH', body }).catch(lastAdmin);
      await list.reload();
    }, okText);

  const users = list.data ?? [];
  const pending = users.filter((u) => u.status === 'pending');
  return (
    <Panel title={`Users${pending.length ? ` · ${pending.length} pending` : ''}`}>
      <Note error={list.error ?? error} ok={ok} retry={list.error ? list.reload : undefined} />
      {list.data && users.length === 0 && <Empty>No users.</Empty>}
      <ul className="list">
        {[...pending, ...users.filter((u) => u.status !== 'pending')].map((u) => (
          <li key={u.id}><article className="stack-sm" aria-label={`User: ${u.displayName}`}>
            <div className="row-between">
              <div className="grow stack-sm" style={{ gap: 2 }}>
                <Trunc as="strong" text={u.displayName} />
                <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                  <Trunc text={u.email} className="mono small muted" />
                  <span className="badge" style={{ flex: "none" }} title="No email verification in v1">unverified</span>
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <span className={`badge ${STATUS_BADGE[u.status]}`}>{u.status}</span>
                {u.owner ? <span className="badge badge-accent">owner</span> : u.role === 'admin' && <span className="badge badge-accent">admin</span>}
                {u.totpEnabled && <span className="badge">2fa</span>}
              </div>
            </div>
            {u.viaInvite && (
              <span className="small dim clamp-2" title={`via ${u.viaInvite.kind} invite${u.viaInvite.groupName ? ` · ${u.viaInvite.groupName}` : ''} · minted by ${u.viaInvite.createdBy.displayName}`}>
                via {u.viaInvite.kind} invite{u.viaInvite.groupName && ` · ${u.viaInvite.groupName}`} · minted by {u.viaInvite.createdBy.displayName}
              </span>
            )}
            <span className="small dim mono">joined {when(u.createdAt)} · last seen {when(u.lastSeenAt)}</span>
            {u.status !== 'deleted' && (
              <div className="row" style={{ gap: 6 }}>
                {u.status === 'pending' && (
                  <>
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => patch(u, { status: 'active' }, 'Approved.')}>Approve</button>
                    <ConfirmButton confirm="Reject (suspend)" disabled={busy} onConfirm={() => patch(u, { status: 'suspended' }, 'Rejected: the account is suspended.')}>Reject (suspend)</ConfirmButton>
                  </>
                )}
                {u.status === 'active' && !u.owner && (
                  <ConfirmButton confirm="Suspend now" disabled={busy} onConfirm={() => patch(u, { status: 'suspended' }, 'Suspended. Their sessions and invites were revoked.')}>Suspend</ConfirmButton>
                )}
                {u.status === 'suspended' && (
                  <>
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => patch(u, { status: 'active' }, 'Reactivated.')}>Reactivate</button>
                    <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => setDeleting(u)}>Delete user</button>
                  </>
                )}
                {u.status !== 'pending' && (
                  <>
                    {u.owner ? (
                      <span className="small muted">Owner: always an admin, can&apos;t be suspended; their password is reset on the server only.</span>
                    ) : (
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => patch(u, { role: u.role === 'admin' ? 'member' : 'admin' }, 'Role changed.')}>
                        {u.role === 'admin' ? 'Make member' : 'Make admin'}
                      </button>
                    )}
                    {!u.owner && <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => run(async () => setReset({ id: u.id, ...(await api<{ url: string }>(`/api/admin/users/${encodeURIComponent(u.id)}/reset-link`, { method: 'POST' })) }))}
                    >
                      Reset link
                    </button>}
                  </>
                )}
              </div>
            )}
            {reset?.id === u.id && <ShownOnce value={reset.url} what="reset link" />}
          </article></li>
        ))}
      </ul>
      {deleting && (
        <DeleteUserDialog
          user={deleting}
          onClose={() => setDeleting(null)}
          // the confirm dialog closes first so a step-up prompt isn't trapped behind it
          onConfirm={() => {
            const u = deleting;
            setDeleting(null);
            void run(async () => {
              await api(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'DELETE' });
              list.setData((d) => d?.filter((x) => x.id !== u.id));
            }, 'Deleted. Their account and data are gone.');
          }}
        />
      )}
      {dialog}
    </Panel>
  );
}

/** v0.29 "Delete user": says exactly what goes and needs the display name or email typed back. */
function DeleteUserDialog({ user, onConfirm, onClose }: { user: AdminUserRow; onConfirm: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const t = typed.trim().toLowerCase();
  const matches = t !== '' && (t === user.displayName.trim().toLowerCase() || t === user.email.toLowerCase());
  return (
    <dialog ref={ref} className="form-dialog" aria-labelledby="del-user-title" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (matches) onConfirm();
        }}
      >
        <h2 id="del-user-title" className="trunc" title={`Delete ${user.displayName}?`} style={{ margin: 0 }}>Delete {user.displayName}?</h2>
        <p style={{ margin: 0, overflowWrap: 'anywhere' }}>
          This permanently deletes <strong>{user.displayName}</strong> ({user.email}): their wishlist items, tracked pages and price alerts,
          manual entries, occasions, group memberships and invitations, notifications, sessions and devices. Gifts they grabbed for
          others stay, shown as &ldquo;Former member&rdquo;, so group totals still add up. Their email can&apos;t be used to sign up again.
        </p>
        <p style={{ margin: 0 }}><strong>This can&apos;t be undone.</strong></p>
        <Field label="Type their display name or email to confirm" name="confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        <div className="row" style={{ gap: 6 }}>
          <button type="submit" className="btn btn-danger" disabled={!matches}>Delete user</button>
          <button type="button" className="btn" onClick={() => ref.current?.close()}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}
