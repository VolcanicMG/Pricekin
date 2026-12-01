'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AMAZON_RETAILER } from '@/lib/ingest/cleanUrl';
import type { Me, MyListingRow, Watch } from '@/lib/types';
import { api, ApiFailure, errorText, money, useApi, when } from '../api';
import { ConfirmButton, Note, useAction } from '../forms';
import { Empty, ExtLink, Panel, Status } from '../ui';
import { CheckReason, ViaSearch } from './CheckReason';
import { ListingStatus, RecheckButton } from './ProductView';
import { WatchEditor } from './WatchEditor';

type Tracked = { productId: string; listingId: string; cleanedAffiliateTag?: true };

function trackError(e: unknown): string {
  if (e instanceof ApiFailure && e.code === 'rate_limited') return 'You’ve tracked a lot of links just now. Wait a minute and try again.';
  if (e instanceof ApiFailure && e.code === 'bad_request') return 'That link isn’t a product page from a supported retailer. Paste the full product URL.';
  return errorText(e);
}

/** Track-a-link form, the viewer's tracked listings, and their watches. */
export function TrackingView() {
  const [url, setUrl] = useState('');
  const [done, setDone] = useState<Tracked | null>(null);
  const [err, setErr] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const listings = useApi<MyListingRow[]>('/api/listings?mine');
  const watches = useApi<Watch[]>('/api/watches');
  const act = useAction();
  // v0.20: admins get a link to set up the search fallback
  const me = useApi<Me>(listings.data?.some((l) => l.status !== 'ok' && !l.searchFallback) ? '/api/me' : null);
  const row = done ? listings.data?.find((l) => l.listingId === done.listingId) : undefined;
  // v0.18: an unsupported listing (e.g. Amazon) is never checked, so there's nothing to wait for
  const pending = done ? row?.status !== 'unsupported' && row?.lastCheckedAt == null : false;
  const { reload } = listings;

  // v0.7: track only writes a placeholder; poll until the worker's first check lands (cap ~2 min).
  useEffect(() => {
    if (!pending) return;
    let n = 0;
    const t = setInterval(() => (++n > 40 ? clearInterval(t) : void reload()), 3000);
    return () => clearInterval(t);
  }, [pending, reload]);

  async function track(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(undefined);
    setDone(null);
    try {
      setDone(await api<Tracked>('/api/track', { method: 'POST', body: { url: url.trim() } }));
      setUrl('');
      void listings.reload();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <form className="panel panel-focal stack-sm" onSubmit={track}>
        <h1 className="label" style={{ margin: 0 }}><label htmlFor="track-url">Track a link</label></h1>
        <div className="row">
          <input id="track-url" className="input search-input grow" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://shop.example.com/products/…" />
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Tracking…' : 'Track'}</button>
        </div>
        <span className="hint">Paste a product page. Pricekin checks its price in the background and keeps the history.</span>
        {err instanceof ApiFailure && err.code === 'track_limit' ? <Note error={err} /> : err !== undefined && <p role="alert" className="note note-error">{trackError(err)}</p>}
        {done && (
          <div role="status" className="note note-ok stack-sm" style={{ gap: 4 }}>
            <span className="row" style={{ gap: 8 }}>
              {pending ? <Status label="Checking the page…" tone="accent" live /> : <span>Tracking.</span>}
              <Link prefetch={false} href={`/products/${done.productId}`}>View the product →</Link>
            </span>
            {row?.status === 'unsupported' && AMAZON_RETAILER.test(row.retailer) && <span className="small">Pricekin reads only Amazon product pages (/dp/ links) on its main stores, so it won&apos;t check this link. The product page links to its price history.</span>}
            {done.cleanedAffiliateTag && <span className="small">Link cleaned: tracking or affiliate parameters removed. Pricekin never adds affiliate links.</span>}
          </div>
        )}
      </form>

      <div className="grid-2">
        <Panel title="My tracked listings">
          {listings.error ? <Note error={listings.error} /> : !listings.data ? <p className="dim small">Loading…</p> : listings.data.length === 0 ? (
            <Empty>Nothing tracked yet. Paste a product link above.</Empty>
          ) : (
            <ul className="list">
              {listings.data.map((l) => (
                <li key={l.listingId} className="stack-sm" style={{ gap: 4 }}>
                  <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                    <Link prefetch={false} href={`/products/${l.productId}`} className="trunc grow" title={l.title}>{l.title}</Link>
                    <span className="mono nowrap" style={{ flex: 'none' }}>{money(l.currentCents)}</span>
                  </div>
                  {l.viaSearch && <span><ViaSearch /></span>}
                  <div className="row-between small">
                    <span className="row" style={{ gap: 8, minWidth: 0 }}>
                      <ExtLink url={l.url} className="trunc muted" title={l.retailer}>{l.retailer}</ExtLink>
                      <ListingStatus status={l.status} />
                      {l.lastCheckedAt ? <span className="dim mono">checked {when(l.lastCheckedAt, true)}</span> : l.status === 'unsupported' ? <span className="dim">not checked</span> : <Status label="Checking…" tone="accent" live />}
                    </span>
                    {l.status === 'unsupported' && !AMAZON_RETAILER.test(l.retailer) && <RecheckButton listingId={l.listingId} onDone={() => void listings.reload()} />}
                    <ConfirmButton confirm="Untrack" disabled={act.busy} onConfirm={() => void act.run(async () => {
                      await api(`/api/listings/${encodeURIComponent(l.listingId)}/track`, { method: 'DELETE' });
                      listings.setData((d) => d?.filter((x) => x.listingId !== l.listingId));
                    }, 'Untracked.')}>Untrack</ConfirmButton>
                  </div>
                  <CheckReason status={l.status} failReason={l.failReason} retailer={l.retailer} searchFallback={l.searchFallback} admin={me.data?.role === 'admin'} />
                </li>
              ))}
            </ul>
          )}
          <Note error={act.error} ok={act.ok} />
          {act.dialog}
        </Panel>

        <Panel title="Watches">
          {watches.error ? <Note error={watches.error} /> : !watches.data ? <p className="dim small">Loading…</p> : watches.data.length === 0 ? (
            <Empty>No watches. Set a target price on any product page.</Empty>
          ) : (
            <ul className="list">
              {watches.data.map((w) => (
                <li key={w.productId}><article className="stack-sm" aria-label={`Watch: ${w.title}`}>
                  <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                    <Link prefetch={false} href={`/products/${w.productId}`} className="trunc grow" title={w.title}>{w.title}</Link>
                    {w.sourceSearchId && <Link prefetch={false} href="/saved-searches" className="badge badge-accent" style={{ flex: 'none' }}>from saved search</Link>}
                    <span style={{ flex: 'none' }}><Status label={w.armed ? 'Armed' : 'Not armed'} tone={w.armed ? 'accent' : 'unknown'} /></span>
                  </div>
                  <details>
                    <summary className="small muted">Target <span className="mono">{w.targetPriceCents === null ? 'any drop' : money(w.targetPriceCents)}</span> · edit</summary>
                    <WatchEditor key={`${w.productId}-${w.targetPriceCents}`} productId={w.productId} watch={w} onChange={watches.reload} />
                  </details>
                </article></li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
