'use client';
import { useState } from 'react';
import type { WebSearchResult } from '@/lib/search/web';
import type { StoreLinks } from '@/lib/wishlist/storeLinks';
import { api } from '../api';
import { Note, useAction } from '../forms';
import { AiCardView } from '../catalog/AiCards';
import { WebResultsList } from '../catalog/WebResults';

/**
 * v0.18 "Find a store link" for an owner's item with no URL: catalog matches first (our data, the owner's A7 view),
 * then optionally the AI agent or (v0.21) web product search on the title. Nothing is written until the owner picks a
 * result, which sets the item's URL through the normal PATCH (that queues auto-tracking).
 */
export function StoreLinkFinder({ itemId, onPicked }: { itemId: string; onPicked: () => void }) {
  const [res, setRes] = useState<(StoreLinks & { ai: boolean }) | null>(null);
  const [web, setWeb] = useState<WebSearchResult | null>(null);
  const find = useAction();
  const webFind = useAction();
  const pick = useAction();
  const path = `/api/items/${encodeURIComponent(itemId)}/store-links`;
  const load = (ai: boolean) =>
    void find.run(async () => setRes({ ...(await api<StoreLinks>(path, ai ? { method: 'POST' } : {})), ai }));
  const loadWeb = () => void webFind.run(async () => setWeb(await api<WebSearchResult>(`${path}/web`, { method: 'POST', body: {} })));
  const pickButton = (url: string) => (
    <button type="button" className="btn btn-sm btn-primary" disabled={pick.busy} onClick={() => void pick.run(async () => {
      await api(`/api/items/${encodeURIComponent(itemId)}`, { method: 'PATCH', body: { url } });
      onPicked();
    })}>Use this link</button>
  );

  if (!res) {
    return (
      <span className="row" style={{ gap: 6 }}>
        <button type="button" className="btn btn-sm" disabled={find.busy} onClick={() => load(false)}>{find.busy ? 'Looking…' : 'Find a store link'}</button>
        <Note error={find.error} />
      </span>
    );
  }
  return (
    <section className="stack-sm store-finder" aria-label="Store link suggestions">
      {res.cards.length === 0
        ? <p className="small muted" style={{ margin: 0 }}>{res.ai ? 'No checked store page found.' : 'Nothing in the catalog matches this title yet.'}</p>
        : (
          <ul className="list">
            {res.cards.map((c) => (
              <li key={c.storeUrl} style={{ padding: 0 }}>
                <AiCardView card={c} actions={pickButton(c.storeUrl!)} />
              </li>
            ))}
          </ul>
        )}
      {res.aiNote && <p className="small muted" style={{ margin: 0 }}>{res.aiNote}</p>}
      {web && (
        <section className="stack-sm" aria-label="On the web">
          <h3 className="label" style={{ margin: 0 }}>On the web</h3>
          <WebResultsList data={web} pick={pickButton} />
        </section>
      )}
      {webFind.busy && <p className="dim label" role="status" style={{ margin: 0 }}>Searching the web…</p>}
      <span className="row" style={{ gap: 6 }}>
        {res.webReady && !web && (
          <button type="button" className="btn btn-sm" disabled={webFind.busy} onClick={loadWeb}>{webFind.busy ? 'Searching the web…' : 'Search the web'}</button>
        )}
        {res.aiReady && !res.ai && (
          <button type="button" className="btn btn-sm" disabled={find.busy} onClick={() => load(true)}>{find.busy ? 'Searching stores…' : 'Search stores with AI'}</button>
        )}
        <button type="button" className="btn btn-sm btn-ghost" disabled={find.busy || webFind.busy} onClick={() => { setRes(null); setWeb(null); }}>Close</button>
      </span>
      {res.aiReady && !res.ai && <span className="hint">AI search sends this item&apos;s title to the AI provider and checks store pages.</span>}
      {res.webReady && !web && <span className="hint">Web search sends this item&apos;s title to search engines through this server&apos;s SearXNG.</span>}
      <Note error={find.error ?? webFind.error ?? pick.error} />
    </section>
  );
}
