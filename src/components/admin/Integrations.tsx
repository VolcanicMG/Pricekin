'use client';
import type { SecretName, SecretStatus } from '@/lib/types';
import { api, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Panel, Status } from '../ui';

const LABELS: Partial<Record<SecretName, string>> = {
  vapid_private_key: 'Web push (VAPID) private key',
};

/** "Configured · db · updated …" / "Set via environment" / "Not set". Values are never readable (C4). */
export function secretStatusText(s: SecretStatus | undefined): string {
  if (!s?.configured) return 'Not set';
  if (s.source === 'env') return 'Set via environment';
  return `Configured · db · updated ${when(s.updatedAt)}`;
}

/** One write-only secret: status, replace, remove. */
export function SecretRow({ name, label, status, onChanged }: { name: SecretName; label: string; status: SecretStatus | undefined; onChanged: () => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <form
      className="stack-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const value = String(new FormData(form).get('value') ?? '');
        void run(async () => {
          await api(`/api/admin/secrets/${name}`, { method: 'PUT', body: { value } });
          form.reset();
          onChanged();
        }, 'Saved.');
      }}
    >
      <div className="row-between">
        <strong>{label}</strong>
        <Status label={secretStatusText(status)} tone={status?.configured ? 'buy' : 'unknown'} />
      </div>
      <div className="pk-secret-row">
        <Field label={`New ${label}`} id={`secret-${name}`} name="value" type="password" autoComplete="new-password" spellCheck={false} required />
        <div className="row" style={{ gap: 6 }}>
          <button className="btn btn-sm" disabled={busy}>Save</button>
          {status?.source === 'db' && (
            <ConfirmButton confirm="Remove" disabled={busy} onConfirm={() => run(async () => { await api(`/api/admin/secrets/${name}`, { method: 'DELETE' }); onChanged(); }, 'Removed.')}>
              Remove
            </ConfirmButton>
          )}
        </div>
      </div>
      <Note error={error} ok={ok} />
      {dialog}
    </form>
  );
}

/** Push key (ai_key lives on the AI page). */
export function Integrations() {
  const list = useApi<SecretStatus[]>('/api/admin/secrets');
  return (
    <Panel title="Integrations">
      <p className="small muted">Keys are write-only: once saved they can be replaced or removed, never read back. An environment value applies when no stored key exists.</p>
      <Note error={list.error} />
      {list.data && (
        <ul className="list">
          {(Object.keys(LABELS) as SecretName[]).map((n) => (
            <li key={n}>
              <SecretRow name={n} label={LABELS[n]!} status={list.data?.find((s) => s.name === n)} onChanged={list.reload} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
