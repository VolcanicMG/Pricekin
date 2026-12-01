'use client';
import { useState } from 'react';
import type { WebSearchStatus } from '@/lib/admin/searchFallback';
import type { SearchFallbackStatus, SearchSourceName, SecretName, SecretStatus } from '@/lib/types';
import { api, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Panel, Status } from '../ui';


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

const SOURCES = [
  { id: 'searxng', label: 'SearXNG (self-hosted)' },
  { id: 'brave', label: 'Brave Search API' },
  { id: 'off', label: 'Off' },
] as const;

/**
 * v0.20 search prices: source picker (SearXNG default / Brave / Off), its limits (step-up), Brave's write-only key,
 * SearXNG health as the worker last saw it, usage and the schedule. Lookups send the product title and store domain out.
 */
function SearchPrices() {
  const st = useApi<SearchFallbackStatus>('/api/admin/search-fallback');
  const { run, busy, error, ok, dialog } = useAction();
  const d = st.data;
  const [pick, setPick] = useState<SearchSourceName | null>(null);
  const source = pick ?? d?.source ?? 'searxng';
  const ready = !!d && (d.source === 'searxng' || (d.source === 'brave' && d.braveKey.configured));
  const next = !d || d.source === 'off' ? 'search prices are off' : !ready ? 'once a key is added' : d.nextSearchAt ? `next search ${inWords(d.nextSearchAt)}` : d.covered ? 'no searches left this month' : 'nothing to search yet';
  const health = d?.searxng.errorAt && (!d.searxng.okAt || d.searxng.errorAt > d.searxng.okAt)
    ? { label: 'Unreachable', tone: 'wait' as const, text: `Last error ${when(d.searxng.errorAt, true)}: ${d.searxng.error ?? 'unknown'}` }
    : d?.searxng.okAt ? { label: 'Reachable', tone: 'buy' as const, text: `Last answered ${when(d.searxng.okAt, true)}` }
      : { label: 'Not checked yet', tone: 'unknown' as const, text: 'The worker checks it every few minutes while SearXNG is the source. Start it with the `search` compose profile, or set SEARXNG_URL for a separate server.' };
  const cap = d ? (d.source === 'brave' ? d.monthlyCap : d.searxngDailyBudget) : 0;
  const used = d ? (d.source === 'brave' ? d.usedThisMonth : d.usedToday) : 0;
  return (
    <Panel title="Search prices">
      <WebProductSearch />
      <p className="small muted">Some stores (Walmart, Best Buy, Target, Amazon and others) block Pricekin&apos;s page checks. Pricekin can instead look those listings up in search results, and keeps a price only when a result is that exact product page. <strong>Each lookup sends the product title and the store&apos;s domain to the search engines.</strong> Search prices can lag the store and are marked &ldquo;via search&rdquo;.</p>
      <p className="note small" style={{ margin: 0 }}><strong>Experimental, off by default.</strong> Search snippets rarely contain prices: in a 16-product test (Walmart, Target, Best Buy, Amazon) the product&apos;s own page came back 9 times and none of those snippets had a price (README, &ldquo;Honest limits&rdquo;). Expect few or no prices from it.</p>
      <Note error={st.error} retry={st.reload} />
      {d && (
        <div className="stack">
          <form
            className="stack-sm"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const body = { source, monthlyCap: Number(f.get('monthlyCap') ?? d.monthlyCap), searxngDailyBudget: Number(f.get('searxngDailyBudget') ?? d.searxngDailyBudget) };
              void run(async () => { await api('/api/admin/search-fallback', { method: 'PUT', body }); setPick(null); await st.reload(); }, 'Saved.');
            }}
          >
            <fieldset className="seg">
              <legend className="label">Source</legend>
              {SOURCES.map((o) => (
                <label key={o.id} className="seg-opt">
                  <input type="radio" name="source" value={o.id} checked={source === o.id} onChange={() => setPick(o.id)} />
                  <span>{o.label}</span>
                </label>
              ))}
            </fieldset>
            {source === 'searxng' && (
              <>
                <p className="small muted" style={{ margin: 0 }}>Pricekin&apos;s own SearXNG service asks Google, Bing and DuckDuckGo, at most one search every 8 seconds. No monthly cap; a daily budget. Upstream engines don&apos;t allow automated searching and may block it; when they do, coverage drops.</p>
                <div className="row-between">
                  <span className="small" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{d.searxng.host ? <>SearXNG at <span className="mono">{d.searxng.host}</span>. </> : null}{health.text}</span>
                  <Status label={health.label} tone={health.tone} />
                </div>
                <Field key={`b${d.searxngDailyBudget}`} label="Daily search budget" name="searxngDailyBudget" id="searxng-budget" type="number" min={0} max={10000} step={1} required defaultValue={d.searxngDailyBudget} hint="Default 500. Urgent listings go first; everything else is searched daily while the budget lasts. 0 pauses searches." />
              </>
            )}
            {source === 'brave' && (
              <>
                <p className="small muted" style={{ margin: 0 }}>Uses about 30 searches/day at the default cap, spread evenly over the month. Items with an occasion in the next 30 days, a target price, or a price that just changed are searched daily; everything else every 4 days. So 30 searches a day cover about 30 urgent items, or about 120 of the rest.</p>
                <Field key={`c${d.monthlyCap}`} label="Monthly query cap" name="monthlyCap" id="brave-cap" type="number" min={0} max={1000000} step={1} required defaultValue={d.monthlyCap} hint="Default 900 stays inside Brave's included $5 (about 1,000 queries) monthly credit. 0 pauses searches." />
              </>
            )}
            <div><button className="btn btn-sm" disabled={busy}>Save</button></div>
          </form>
          {source === 'brave' && <SecretRow name="brave_key" label="Brave Search API key" status={d.braveKey} onChanged={st.reload} />}
          <div className="stack-sm">
            <strong>{d.source === 'brave' ? `This month (${d.month})` : 'Today'}</strong>
            {d.source !== 'off' && (
              <>
                <progress className="pk-meter" max={Math.max(cap, 1)} value={Math.min(used, cap)} aria-label={d.source === 'brave' ? 'Monthly search budget used' : 'Daily search budget used'} />
                <span className="mono small">{d.source === 'brave' ? `${d.usedThisMonth} of ${d.monthlyCap} searches used this month · today ${d.usedToday} of ${d.budgetToday}` : `${d.usedToday} of ${d.searxngDailyBudget} searches used today`}</span>
              </>
            )}
            <span className="small">{d.covered} listing{d.covered === 1 ? '' : 's'} covered · {next}</span>
            {d.covered > 0 && <span className="small muted">{d.hot} searched daily · {d.due} due now</span>}
          </div>
        </div>
      )}
      <Note error={error} ok={ok} />
      {dialog}
    </Panel>
  );
}

/**
 * v0.21 web product search toggle (default on). The app's own SearXNG config and a live probe; turning it on or off
 * needs step-up. Says plainly what leaves the box.
 */
function WebProductSearch() {
  const st = useApi<WebSearchStatus>('/api/admin/web-search');
  const { run, busy, error, ok, dialog } = useAction();
  const d = st.data;
  const set = (enabled: boolean) => void run(async () => { await api('/api/admin/web-search', { method: 'PUT', body: { enabled } }); await st.reload(); }, enabled ? 'Web product search is on.' : 'Web product search is off.');
  const state = !d ? null : !d.configured ? { label: 'Not configured', tone: 'unknown' as const } : !d.enabled ? { label: 'Off', tone: 'unknown' as const }
    : d.reachable ? { label: 'On', tone: 'buy' as const } : { label: 'On · unreachable', tone: 'wait' as const };
  return (
    <div className="stack-sm" style={{ paddingBottom: 16, marginBottom: 16, borderBottom: '1px solid var(--line)' }}>
      <div className="row-between">
        <strong>Web product search</strong>
        {state && <Status label={state.label} tone={state.tone} />}
      </div>
      <p className="small muted" style={{ margin: 0 }}>Adds &ldquo;On the web&rdquo; results to Search and to &ldquo;Find a store link&rdquo;, without AI. <strong>People&apos;s search text and wishlist item titles go to search engines through SearXNG.</strong> Pricekin then checks the top product pages itself for a verified price; stores that block checks show without a price.</p>
      <Note error={st.error} retry={st.reload} />
      {d && !d.configured && <p className="small muted" style={{ margin: 0 }}>Set <span className="mono">SEARXNG_URL</span> in <span className="mono">.env.search</span> (the app and worker both load it) to turn this on. Until then, Search shows no web section.</p>}
      {d?.configured && (
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <span className="small" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>SearXNG at <span className="mono">{d.host}</span>: {d.reachable ? 'reachable from the app.' : 'not reachable from the app right now.'}</span>
          {d.enabled
            ? <ConfirmButton className="btn btn-sm" confirm="Turn off web search" disabled={busy} onConfirm={() => set(false)}>Turn off</ConfirmButton>
            : <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => set(true)}>Turn on</button>}
        </div>
      )}
      <Note error={error} ok={ok} />
      {dialog}
    </div>
  );
}

/** "in 3 hours" / "in 2 days" / "within the hour" for a future ISO time. */
function inWords(iso: string): string {
  const min = (new Date(iso).getTime() - Date.now()) / 60_000;
  if (min < 60) return 'within the hour';
  if (min < 48 * 60) return `in ${Math.round(min / 60)} hour${Math.round(min / 60) === 1 ? '' : 's'}`;
  return `in ${Math.round(min / 1440)} days`;
}

/** Web push (N1): POST /api/admin/push generates (rotate: POST /api/admin/push/rotate, step-up) the VAPID keypair server-side; the private key is never shown. */
export function Integrations() {
  const push = useApi<{ enabled: boolean; vapidPublicKey: string | null }>('/api/admin/push');
  const { run, busy, error, ok, dialog } = useAction();
  const on = !!push.data?.enabled;
  // v0.18: on/off need no step-up; only rotation (which signs every device out) asks for the password
  const act = (path: string, method: 'POST' | 'DELETE', done: string) =>
    void run(async () => {
      await api(path, { method });
      await push.reload();
    }, done);
  return (
    <div className="stack">
      <SearchPrices />
      <Panel title="Push notifications">
        <p className="small muted">Pricekin generates its own push keys. Turning push on lets members get alerts on their devices. Turning it off only pauses sending: devices stay signed up and get alerts again when you turn it back on. Rotating the keys signs every device out of push.</p>
        <Note error={push.error} retry={push.reload} />
        {push.data && (
          <div className="stack-sm">
            <Status label={on ? 'Push is on' : 'Push is off'} tone={on ? 'buy' : 'unknown'} />
            {push.data.vapidPublicKey && <span className="trunc mono small dim" title={push.data.vapidPublicKey}>Public key {push.data.vapidPublicKey}</span>}
            <div className="row" style={{ gap: 8 }}>
              {!on && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act('/api/admin/push', 'POST', 'Push is on.')}>Turn on push</button>}
              {push.data.vapidPublicKey && <ConfirmButton className="btn btn-sm" confirm="Rotate keys" disabled={busy} onConfirm={() => act('/api/admin/push/rotate', 'POST', 'Keys rotated. Members need to turn push on again.')}>Rotate keys</ConfirmButton>}
              {on && <ConfirmButton confirm="Turn off push" disabled={busy} onConfirm={() => act('/api/admin/push', 'DELETE', 'Push is off. Devices stay signed up.')}>Turn off</ConfirmButton>}
            </div>
          </div>
        )}
        <Note error={error} ok={ok} />
        {dialog}
      </Panel>
    </div>
  );
}
