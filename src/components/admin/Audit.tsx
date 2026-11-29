'use client';
import { useState } from 'react';
import type { AuditRow } from '@/lib/types';
import { api, useApi, when } from '../api';
import { Note, useAction } from '../forms';
import { Empty, Panel } from '../ui';

/** Compact `key=value` rendering; plain text only. */
const metaText = (m: Record<string, unknown>) =>
  Object.entries(m).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ');

type AuditPage = { rows: AuditRow[]; nextCursor: string | null };

/** Audit log, newest first; "Load older" pages with ?before=<nextCursor>. */
export function Audit() {
  const first = useApi<AuditPage>('/api/admin/audit');
  const [older, setOlder] = useState<AuditRow[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const { run, busy, error } = useAction();
  const rows = [...(first.data?.rows ?? []), ...older];
  const next = cursor === undefined ? first.data?.nextCursor ?? null : cursor;

  return (
    <Panel title="Audit log">
      <Note error={first.error ?? error} retry={first.reload} />
      {first.data?.rows.length === 0 && <Empty>No events yet.</Empty>}
      {rows.length > 0 && (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Scrollable table">
          <table className="pk-audit">
            <thead>
              <tr><th className="label">Time</th><th className="label">Actor</th><th className="label">IP</th><th className="label">Action</th><th className="label">Target</th><th className="label">Details</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="mono small" data-label="Time">{when(r.at, true)}</td>
                  <td data-label="Actor">{r.actor?.displayName ?? <span className="dim">system</span>}</td>
                  <td className="mono small" data-label="IP">{r.ipPrefix ?? '—'}</td>
                  <td className="mono small" data-label="Action">{r.action}</td>
                  <td className="mono small" data-label="Target">{r.target ?? '—'}</td>
                  <td className="mono small muted" data-label="Details">{metaText(r.meta) || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && (
        <button
          type="button"
          className="btn btn-sm"
          style={{ marginTop: 12 }}
          disabled={busy}
          onClick={() => run(async () => {
            const page = await api<AuditPage>(`/api/admin/audit?before=${encodeURIComponent(next)}`);
            setOlder((o) => [...o, ...page.rows]);
            setCursor(page.nextCursor);
          })}
        >
          Load older
        </button>
      )}
    </Panel>
  );
}
