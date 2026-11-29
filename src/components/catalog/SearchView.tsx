'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ParsedQuery, SearchResult } from '@/lib/types';
import { api, ApiFailure, money, useApi } from '../api';
import { Note, useAction } from '../forms';
import { Empty, ProductImage, VerdictBadge } from '../ui';

/** Search front page. The query lives in `?q=&ai=1` so reload/back work. */
export function SearchView({ initialQ, initialAi }: { initialQ: string; initialAi: boolean }) {
  const router = useRouter();
  const [text, setText] = useState(initialQ);
  const [ai, setAi] = useState(initialAi);
  const [q, setQ] = useState(initialQ);
  const [aiDown, setAiDown] = useState(false);
  const useAi = ai && !aiDown;
  const { data, error, loading } = useApi<SearchResult>(q ? `/api/search?q=${encodeURIComponent(q)}${useAi ? '&ai=true' : ''}` : null);
  // AI hard-failed: retry with the rule parser and say so.
  if (useAi && error instanceof ApiFailure && error.code === 'ai_unavailable') setAiDown(true);

  function go(next: string, nextAi: boolean) {
    const t = next.trim();
    setQ(t);
    setAiDown(false);
    router.replace(t ? `/search?q=${encodeURIComponent(t)}${nextAi ? '&ai=1' : ''}` : '/search', { scroll: false });
  }

  return (
    <div className="stack">
      <form className="panel panel-focal stack-sm" role="search" onSubmit={(e) => { e.preventDefault(); go(text, ai); }}>
        <h1 className="label" style={{ margin: 0 }}><label htmlFor="q">Search products</label></h1>
        <div className="row">
          <input id="q" className="input search-input grow" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="4k tv under $500" maxLength={200} autoFocus />
          <button className="btn btn-primary">Search</button>
        </div>
        <label className="check small muted">
          <input type="checkbox" role="switch" checked={ai} onChange={(e) => { setAi(e.target.checked); if (q) go(q, e.target.checked); }} />
          <span>AI assisted <span className="dim">— rewrites your query only; never ranks results</span></span>
        </label>
      </form>

      {q && (loading ? (
        <p className="dim label" role="status">Searching…</p>
      ) : error && !(useAi && error instanceof ApiFailure && error.code === 'ai_unavailable') ? (
        <Note error={error} />
      ) : data ? (
        <section className="stack-sm" aria-label="Results">
          <div className="row-between" style={{ alignItems: 'flex-start' }}>
            <Parsed parsed={data.parsed} usedAi={data.usedAi} />
            <SaveSearch q={q} maxCents={data.parsed.maxCents ?? null} />
          </div>
          {ai && !data.usedAi && <p className="note small" role="status">AI unavailable — fell back to the rule parser.</p>}
          {data.results.length === 0 ? (
            <Empty>No matches for “{q}”. Try fewer words, or track a product link directly.</Empty>
          ) : (
            <ul className="list panel" style={{ padding: '4px 8px' }}>
              {data.results.map((r) => (
                <li key={r.productId} style={{ padding: 0 }}>
                  <Link prefetch={false} href={`/products/${r.productId}`} className="card-link result-row">
                    <ProductImage imageId={r.imageId} size={56} />
                    <div className="grow stack-sm" style={{ gap: 4 }}>
                      <span className="clamp-2" title={r.title}>{r.title}</span>
                      <span className="dim small clamp-2">{r.matchReason}</span>
                    </div>
                    <div className="result-price">
                      <span className="mono">{money(r.best?.cents)}</span>
                      {r.best && <span className="dim small trunc" title={r.best.retailer}>{r.best.retailer}</span>}
                      <VerdictBadge verdict={r.verdict} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null)}
    </div>
  );
}

function Parsed({ parsed, usedAi }: { parsed: ParsedQuery; usedAi: boolean }) {
  const chips = [
    ...parsed.terms,
    ...(parsed.category ? [`category: ${parsed.category}`] : []),
    ...(parsed.minCents !== undefined ? [`min: ${money(parsed.minCents)}`] : []),
    ...(parsed.maxCents !== undefined ? [`max: ${money(parsed.maxCents)}`] : []),
    ...Object.entries(parsed.specs).map(([k, v]) => `${k}: ${v}`),
  ];
  return (
    <div className="row" style={{ gap: 6 }}>
      <span className="label">Understood as</span>
      {usedAi ? <span className="badge badge-accent">AI</span> : <span className="badge">rule parser</span>}
      {chips.map((c, i) => <span key={i} className="badge chip" title={c}>{c}</span>)}
    </div>
  );
}

/** v0.8: save the current query; it runs daily and turns new matches into watches. */
function SaveSearch({ q, maxCents }: { q: string; maxCents: number | null }) {
  const { run, busy, error, ok } = useAction();
  if (ok) return <span className="small" role="status">Saved · <Link prefetch={false} href="/saved-searches">manage</Link></span>;
  return (
    <span className="stack-sm" style={{ alignItems: 'flex-end', gap: 4 }}>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} title="Runs daily; new matches become watches"
        onClick={() => void run(() => api('/api/saved-searches', { method: 'POST', body: { q, maxCents, aiDiscovery: false } }), 'saved')}>
        Save this search
      </button>
      <Note error={error} />
    </span>
  );
}
