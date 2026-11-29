'use client';
import type { RevealRequestForGrabber } from '@/lib/types';
import { api, useApi, when } from '../api';
import { Note, useAction } from '../forms';
import { Empty, Panel } from '../ui';

/** A2 from the grabber's side: answer or withdraw; the owner only ever sees accepted names. */
export function Reveals() {
  const reveals = useApi<RevealRequestForGrabber[]>('/api/reveals?mine');
  return (
    <div className="stack">
      <h1>Reveals</h1>
      <p className="muted">When someone asks who got them a gift, you choose whether to tell them.</p>
      <Note error={reveals.error} />
      {reveals.loading && !reveals.data && <p className="dim">Loading…</p>}
      {reveals.data?.length === 0 && <Empty>No one has asked yet.</Empty>}
      {reveals.data && reveals.data.length > 0 && (
        <Panel title="Requests">
          <ul className="list">
            {reveals.data.map((r) => <li key={r.id}><RevealRow r={r} onChange={() => void reveals.reload()} /></li>)}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function RevealRow({ r, onChange }: { r: RevealRequestForGrabber; onChange: () => void }) {
  const { run, busy, error, dialog } = useAction();
  const post = (path: string, body?: unknown) => void run(() => api(`/api/reveals/${encodeURIComponent(r.id)}/${path}`, { method: 'POST', body })).then((ok) => ok && onChange());
  return (
    <div className="wl-item">
      <p><strong>{r.item.owner.displayName}</strong> asked who got <strong>{r.item.title}</strong></p>
      <span className="small dim">{when(r.createdAt)}</span>
      {r.myAnswer === null && (
        <>
          <ul className="small muted wl-bullets">
            <li>Accept shares your display name with them.</li>
            <li>Decline and they&apos;re never told you said no.</li>
          </ul>
          <div className="row">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('answer', { answer: 'accepted' })}>Accept</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('answer', { answer: 'declined' })}>Decline</button>
          </div>
        </>
      )}
      {r.myAnswer === 'accepted' && (
        <div className="row-between">
          <span className="small muted grow">You shared your name. Withdrawing removes it from what they see.</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => post('withdraw')}>Withdraw</button>
        </div>
      )}
      {r.myAnswer === 'declined' && <span className="small muted">You declined. They aren&apos;t told.</span>}
      {r.myAnswer === 'withdrawn' && <span className="small muted">You withdrew your name.</span>}
      <Note error={error} />
      {dialog}
    </div>
  );
}
