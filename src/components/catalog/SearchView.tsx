'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { AgentSearchResult } from '@/lib/ai/cards';
import type { WebSearchResult } from '@/lib/search/web';
import type { ParsedQuery } from '@/lib/types';
import { api, money, useApi } from '../api';
import { Note, useAction } from '../forms';
import { Empty, ProductImage, VerdictBadge } from '../ui';
import { describeParsed, lookingFor } from '@/lib/search/describe';
import { AiCardView } from './AiCards';
import { WebResultsList } from './WebResults';

/**
 * Search front page. The query lives in `?q=&ai=1` so reload/back work, but the AI agent only runs on an explicit
 * Search/toggle (a POST, v0.17): a link to `?ai=1` alone never spends the viewer's AI calls.
 * `hasProducts` (any product searchable for this viewer) and `aiReady` (an admin connected AI) shape the empty states.
 * `webReady` (v0.21): web product search is on; it also runs only on an explicit Search (a POST that spends budget).
 */
export function SearchView({ initialQ, initialAi, hasProducts, aiReady, webReady }: { initialQ: string; initialAi: boolean; hasProducts: boolean; aiReady: boolean; webReady: boolean }) {
  const router = useRouter();
  const [text, setText] = useState(initialQ);
  const [ai, setAi] = useState(initialAi);
  const [q, setQ] = useState(initialQ);
  const [aiRun, setAiRun] = useState<{ q: string; data?: AgentSearchResult; error?: unknown } | null>(null);
  const aiActive = !!q && aiRun?.q === q;
  const plain = useApi<AgentSearchResult>(q && !aiActive ? `/api/search?q=${encodeURIComponent(q)}` : null);
  const data = aiActive ? aiRun.data : plain.data;
  const error = aiActive ? aiRun.error : plain.error;
  const loading = aiActive ? !aiRun.data && !aiRun.error : plain.loading;

  const [web, setWeb] = useState<{ q: string; data?: WebSearchResult; error?: unknown } | null>(null);

  async function runWeb(t: string) {
    setWeb({ q: t });
    try {
      const d = await api<WebSearchResult>('/api/search/web', { method: 'POST', body: { q: t } });
      setWeb((s) => (s?.q === t ? { q: t, data: d } : s));
    } catch (e) {
      setWeb((s) => (s?.q === t ? { q: t, error: e } : s));
    }
  }

  async function runAi(t: string) {
    setAiRun({ q: t });
    try {
      const d = await api<AgentSearchResult>('/api/search', { method: 'POST', body: { q: t } });
      setAiRun((s) => (s?.q === t ? { q: t, data: d } : s));
    } catch (e) {
      setAiRun((s) => (s?.q === t ? { q: t, error: e } : s));
    }
  }

  function go(next: string, nextAi: boolean) {
    const t = next.trim();
    setQ(t);
    if (t && nextAi) void runAi(t);
    else setAiRun(null);
    if (t && webReady && web?.q !== t) void runWeb(t);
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
          <span>AI assisted <span className="dim">— an AI agent searches tracked products and checks store pages. Sends your search text to the AI provider.</span></span>
        </label>
      </form>

      {!hasProducts && !q && <EmptyCatalog aiReady={aiReady} />}

      {q && (loading ? (
        <p className="dim label" role="status">Searching…</p>
      ) : error ? (
        <Note error={error} />
      ) : data ? (
        <section className="stack-sm" aria-label="Results">
          <div className="row-between" style={{ alignItems: 'flex-start' }}>
            <Parsed parsed={data.parsed} usedAi={data.usedAi} />
            <SaveSearch q={q} maxCents={data.parsed.maxCents ?? null} />
          </div>
          {data.aiNote ? <p className="note small" role="status">{data.aiNote}</p>
            : ai && !aiActive && <p className="note small" role="status">These are regular results. Press Search to run the AI agent.</p>}
          {data.cards ? (
            <ul className="list panel" style={{ padding: '4px 8px' }} aria-label="AI picks">
              {data.cards.map((c) => <li key={c.productId ?? c.storeUrl ?? c.title} style={{ padding: 0 }}><AiCardView card={c} /></li>)}
            </ul>
          ) : data.results.length === 0 ? (
            !hasProducts ? <EmptyCatalog aiReady={aiReady} /> : (
              <Empty>
                <span className="stack-sm" style={{ gap: 4 }}>
                  <span>No {lookingFor(data.parsed)} yet.</span>
                  <span className="small">Try a higher price cap, fewer specs or fewer words, or <Link prefetch={false} href="/tracking">track a product link</Link>.</span>
                </span>
              </Empty>
            )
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

      {q && webReady && <WebSection run={web?.q === q ? web : null} onRun={() => void runWeb(q)} />}
    </div>
  );
}

/** v0.21 "On the web": SearXNG results, verified by our own page checks where the store allows it. */
function WebSection({ run, onRun }: { run: { data?: WebSearchResult; error?: unknown } | null; onRun: () => void }) {
  return (
    <section className="stack-sm" aria-label="On the web" aria-busy={!!run && !run.data && !run.error}>
      <div className="row-between" style={{ alignItems: 'baseline' }}>
        <h2 className="label" style={{ margin: 0 }}>On the web</h2>
        <span className="hint">Sends your search text to search engines through this server&apos;s SearXNG.</span>
      </div>
      {!run ? (
        <span><button type="button" className="btn btn-sm" onClick={onRun}>Search the web for this</button></span>
      ) : run.error ? (
        <Note error={run.error} />
      ) : !run.data ? (
        <p className="dim label" role="status">Searching the web… <span className="hint">checking store pages can take up to half a minute</span></p>
      ) : (
        <WebResultsList data={run.data} />
      )}
    </section>
  );
}

function Parsed({ parsed, usedAi }: { parsed: ParsedQuery; usedAi: boolean }) {
  const chips = describeParsed(parsed);
  return (
    <div className="row" style={{ gap: 6, minWidth: 0 }}>
      <span className="label">Understood as</span>
      {chips.length ? chips.map((c, i) => <span key={i} className="badge chip trunc" title={c}>{c}</span>) : <span className="dim small">anything</span>}
      {usedAi && <span className="badge badge-accent">AI</span>}
    </div>
  );
}

/** Honest scope: search only covers products tracked on this server. */
function EmptyCatalog({ aiReady }: { aiReady: boolean }) {
  return (
    <div className="note stack-sm" role="status" style={{ gap: 4 }}>
      <span>Search looks through products tracked on this server, and there are none yet.</span>
      <span className="small">
        Paste a product link on <Link prefetch={false} href="/tracking">Tracking</Link> to start
        {aiReady ? <>, or <Link prefetch={false} href="/saved-searches">save a search</Link> with AI lookup on to find new ones.</> : '. An admin can connect AI so saved searches can find new products too.'}
      </span>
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
