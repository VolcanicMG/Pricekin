'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiFailure, money, toCents, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, Panel, Status, Trunc } from '../ui';
import type { SuggestionCard } from '@/lib/ai/cards';
import type { SavedSearch } from '@/lib/types';
import { AiCardView } from './AiCards';

const MAX = 20;

/** v0.8 saved searches: run daily, matches become watches. */
export function SavedSearches() {
  const list = useApi<SavedSearch[]>('/api/saved-searches');
  const [editing, setEditing] = useState<string | null>(null);
  const act = useAction();
  const full = (list.data?.length ?? 0) >= MAX;

  return (
    <div className="stack">
      <div className="row-between">
        <h1 style={{ margin: 0 }}>Saved searches</h1>
        <span className="label">{list.data?.length ?? 0} / {MAX}</span>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Each saved search runs once a day. New matches among tracked products become watches, and you get a notification.
        With AI lookup on, new store pages it finds show up below as suggestions: nothing is tracked until you choose Track.
      </p>
      <Suggestions />
      <div className="grid-2">
        <Panel title="Your searches">
          {list.error ? <Note error={list.error} /> : !list.data ? <p className="dim small">Loading…</p> : list.data.length === 0 ? (
            <Empty>No saved searches yet.</Empty>
          ) : (
            <ul className="list">
              {list.data.map((s) => (
                <li key={s.id}><article className="stack-sm" aria-label={`Saved search: ${s.q}`}>
                  {editing === s.id ? (
                    <SearchForm initial={s} onDone={() => { setEditing(null); void list.reload(); }} onCancel={() => setEditing(null)} />
                  ) : (
                    <>
                      <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                        <Link prefetch={false} href={`/search?q=${encodeURIComponent(s.q)}`} className="grow" style={{ minWidth: 0 }}><Trunc text={s.q} as="strong" /></Link>
                        <span className="badge badge-accent" style={{ flex: 'none' }}>{s.matchCount} match{s.matchCount === 1 ? '' : 'es'}</span>
                      </div>
                      <div className="row small dim" style={{ gap: 8 }}>
                        {s.maxCents !== null && <span className="mono">≤ {money(s.maxCents)}</span>}
                        {s.aiDiscovery && <Status label="AI lookup" tone="accent" />}
                        <span className="mono">last run {s.lastRunAt ? when(s.lastRunAt, true) : 'never'}</span>
                        <span className="mono">next {when(s.nextRunAt, true)}</span>
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        <button type="button" className="btn btn-sm" disabled={act.busy} onClick={() => void act.run(async () => {
                          await api(`/api/saved-searches/${encodeURIComponent(s.id)}/run`, { method: 'POST' });
                          await list.reload();
                        }, `Ran “${s.q.slice(0, 40)}”. New matches show up as watches.`)}>Run now</button>
                        <button type="button" className="btn btn-sm" onClick={() => setEditing(s.id)}>Edit</button>
                        <ConfirmButton confirm="Delete" disabled={act.busy} onConfirm={() => void act.run(async () => {
                          await api(`/api/saved-searches/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
                          list.setData((d) => d?.filter((x) => x.id !== s.id));
                        }, 'Deleted. Watches it created stay.')}>Delete</ConfirmButton>
                      </div>
                    </>
                  )}
                </article></li>
              ))}
            </ul>
          )}
          <Note error={act.error} ok={act.ok} />
          {act.dialog}
        </Panel>
        <Panel title="New saved search" focal>
          {full ? <p className="muted small">You have {MAX} saved searches, the limit. Delete one to add another.</p> : <SearchForm onDone={() => void list.reload()} />}
        </Panel>
      </div>
    </div>
  );
}

/** Create (no `initial`) or edit a saved search. */
export function SearchForm({ initial, q: presetQ, onDone, onCancel }: { initial?: SavedSearch; q?: string; onDone: () => void; onCancel?: () => void }) {
  const { run, busy, error, ok, dialog, setError } = useAction();
  const [ai, setAi] = useState(initial?.aiDiscovery ?? false);
  const id = initial?.id ?? 'new';
  return (
    <form
      className="stack-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const q = String(f.get('q') ?? '').trim();
        const rawMax = String(f.get('max') ?? '').trim();
        const maxCents = rawMax ? toCents(rawMax) : null;
        if (rawMax && maxCents === null) return setError(new ApiFailure('bad_request', 'Max price should look like 499.99.', 400));
        const body = { q, maxCents, aiDiscovery: ai };
        void run(async () => {
          await api(initial ? `/api/saved-searches/${encodeURIComponent(initial.id)}` : '/api/saved-searches', { method: initial ? 'PATCH' : 'POST', body });
          if (!initial) form.reset();
          onDone();
        }, initial ? null : 'Saved. It runs once a day.');
      }}
    >
      <Field label="Search" id={`ss-q-${id}`} name="q" required maxLength={200} defaultValue={initial?.q ?? presetQ} placeholder="4k tv under $500" />
      <Field label="Max price (optional)" id={`ss-max-${id}`} name="max" inputMode="decimal" defaultValue={initial?.maxCents != null ? (initial.maxCents / 100).toFixed(2) : ''} hint="Becomes the target price on watches it creates." />
      <label className="check small">
        <input type="checkbox" role="switch" checked={ai} onChange={(e) => setAi(e.target.checked)} />
        <span>AI lookup <span className="dim">— sends your search text to the AI provider to find product pages on the web. We check each page ourselves and suggest it; you decide what to track.</span></span>
      </label>
      <Note error={error} ok={ok} />
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn-primary" disabled={busy}>{initial ? 'Save' : 'Save search'}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
      </div>
      {dialog}
    </form>
  );
}

/** v0.17: checked pages AI lookup found; the owner tracks or dismisses each (nothing is tracked automatically). */
function Suggestions() {
  const list = useApi<SuggestionCard[]>('/api/saved-searches/suggestions');
  const act = useAction();
  const drop = (id: string) => list.setData((d) => d?.filter((x) => x.suggestionId !== id));
  if (list.error) return <Note error={list.error} retry={list.reload} />;
  if (!list.data?.length) return null;
  return (
    <Panel title={`Suggestions (${list.data.length})`} focal>
      <ul className="list">
        {list.data.map((c) => (
          <li key={c.suggestionId} style={{ padding: 0 }}>
            <span className="small dim" style={{ display: 'block', padding: '8px 8px 0' }}>For <Trunc text={`“${c.q}”`} /></span>
            <AiCardView card={c} actions={
              <span className="row" style={{ gap: 6 }}>
                <button type="button" className="btn btn-sm btn-primary" disabled={act.busy} onClick={() => void act.run(async () => {
                  await api(`/api/saved-searches/suggestions/${encodeURIComponent(c.suggestionId)}/track`, { method: 'POST' });
                  drop(c.suggestionId);
                }, 'Tracking it. Find it on Tracking.')}>Track</button>
                <button type="button" className="btn btn-sm btn-ghost" disabled={act.busy} onClick={() => void act.run(async () => {
                  await api(`/api/saved-searches/suggestions/${encodeURIComponent(c.suggestionId)}`, { method: 'DELETE' });
                  drop(c.suggestionId);
                }, 'Dismissed.')}>Dismiss</button>
              </span>
            } />
          </li>
        ))}
      </ul>
      <Note error={act.error} ok={act.ok} />
    </Panel>
  );
}
