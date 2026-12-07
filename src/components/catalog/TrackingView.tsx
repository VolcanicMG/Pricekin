'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AMAZON_RETAILER } from '@/lib/ingest/cleanUrl';
import type { ManualEntry, MyListingRow, Watch } from '@/lib/types';
import { ago, api, ApiFailure, errorText, money, toCents, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, ExtLink, Panel, Status, Trunc } from '../ui';
import { CheckReason } from './CheckReason';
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
  const [adding, setAdding] = useState(false);
  const listings = useApi<MyListingRow[]>('/api/listings?mine');
  const manual = useApi<ManualEntry[]>('/api/manual');
  const watches = useApi<Watch[]>('/api/watches');
  const act = useAction();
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
        <span className="row small" style={{ gap: 8 }}>
          <span className="muted">Can&apos;t paste a link, or the store isn&apos;t supported?</span>
          <button type="button" className="btn btn-sm" aria-expanded={adding} aria-controls="manual-add" onClick={() => setAdding((a) => !a)}>Add manually</button>
        </span>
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

      {adding && <ManualAdd onCancel={() => setAdding(false)} />}

      <div className="grid-2">
        <Panel title="My tracked listings">
          {listings.error ? <Note error={listings.error} /> : !listings.data ? <p className="dim small">Loading…</p> : listings.data.length === 0 && !manual.data?.length ? (
            <Empty>Nothing tracked yet. Paste a product link above, or add something manually.</Empty>
          ) : (
            <ul className="list">
              {listings.data.map((l) => (
                <li key={l.listingId} className="stack-sm" style={{ gap: 4 }}>
                  <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                    <Link prefetch={false} href={`/products/${l.productId}`} className="trunc grow" title={l.title}>{l.title}</Link>
                    <span className="mono nowrap" style={{ flex: 'none' }}>{money(l.currentCents)}</span>
                  </div>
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
                  <CheckReason status={l.status} failReason={l.failReason} retailer={l.retailer} />
                </li>
              ))}
              {manual.data?.map((m) => (
                <li key={m.id} className="stack-sm" style={{ gap: 4 }}>
                  <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                    <Link prefetch={false} href={`/manual/${m.id}`} className="trunc grow" title={m.title}>{m.title}</Link>
                    <span className="mono nowrap" style={{ flex: 'none' }}>{money(m.current?.cents)}</span>
                  </div>
                  <div className="row small" style={{ gap: 8, minWidth: 0 }}>
                    <span className="badge">Manual</span>
                    {m.store && <Trunc text={m.store} className="muted" />}
                    <span className="dim mono nowrap">{m.current ? `updated ${ago(m.current.observedAt)}` : 'no price yet'}</span>
                    {m.targetReached && <Status label="Target reached" tone="buy" />}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Note error={manual.error} />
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

/** v0.26 "Add manually": something Pricekin can't check (in-store, unsupported shop, no link). Opens its page on save. */
function ManualAdd({ onCancel }: { onCancel: () => void }) {
  const router = useRouter();
  const { run, busy, error, setError } = useAction();
  return (
    <form
      id="manual-add"
      className="panel stack-sm"
      aria-labelledby="manual-add-h"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const s = (k: string) => String(f.get(k) ?? '').trim();
        const cents = s('price') ? toCents(s('price')) : null;
        if (s('price') && cents === null) return setError(new ApiFailure('bad_request', 'Enter the price like 249.99.', 400));
        void run(async () => {
          const m = await api<ManualEntry>('/api/manual', { method: 'POST', body: { title: s('title'), store: s('store'), url: s('url') || null, ...(cents !== null ? { price: { cents } } : {}) } });
          router.push(`/manual/${encodeURIComponent(m.id)}`);
        });
      }}
    >
      <h2 id="manual-add-h" className="label" style={{ margin: 0 }}>Add manually</h2>
      <span className="hint">You enter the price yourself and keep it up to date. Only you can see it.</span>
      <Field id="manual-title" label="What is it?" name="title" required maxLength={300} placeholder="Cast iron skillet, 12 in" />
      <div className="row wl-pair">
        <Field id="manual-store" label="Store" name="store" maxLength={100} placeholder="Costco, Etsy seller…" />
        <Field id="manual-price" label="Price now (optional)" name="price" inputMode="decimal" className="input input-mono" placeholder="49.99" />
      </div>
      <Field id="manual-url" label="Link (optional)" name="url" type="url" inputMode="url" placeholder="https://" />
      <div className="row">
        <button className="btn btn-primary" disabled={busy}>Add</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
      <Note error={error} />
    </form>
  );
}
