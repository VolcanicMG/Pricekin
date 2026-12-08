'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AMAZON_RETAILER, storeNameOf } from '@/lib/ingest/cleanUrl';
import type { DealStats as Deal, FindStoresStatus, ManualEntry, Me, MyListingRow, ProductPage, StoreSearch, Watch } from '@/lib/types';
import { api, ApiFailure, money, useApi, when } from '../api';
import { Field, Note, useAction } from '../forms';
import { usePricePoll } from '../usePricePoll';
import { Empty, ExtLink, Loading, Panel, ProductImage, Spinner, Status, Trunc, VerdictBadge } from '../ui';
import { safeHref } from '@/lib/http/safeHref';
import { CheckReason } from './CheckReason';
import { findAtLinks } from './findAt';
import { PriceChart } from './PriceChart';
import { WatchEditor } from './WatchEditor';

/** Product detail: deal math (focal), price history, retailers, watch. */
export function ProductView({ id }: { id: string }) {
  const { data: p, error, loading, reload } = useApi<ProductPage>(`/api/products/${encodeURIComponent(id)}`);
  const watches = useApi<Watch[]>('/api/watches');

  if (loading && !p) return <div><Loading /></div>;
  if (error instanceof ApiFailure && error.code === 'not_found') return <div><h1>Not found</h1><Empty>This product doesn&apos;t exist or isn&apos;t available to you.</Empty></div>;
  if (error || !p) return <div><h1>Product</h1><Note error={error} /></div>;

  const watch = watches.data?.find((w) => w.productId === p.id);
  return (
    <div className="stack">
      <header className="row product-head" style={{ alignItems: 'flex-start' }}>
        <ProductImage imageId={p.imageId} size={72} />
        <div className="grow">
          <h1 className="product-title">{p.title}</h1>
          <p className="mono dim small" style={{ margin: 0 }}>{[p.brand, p.model, p.gtin && `GTIN ${p.gtin}`].filter(Boolean).join(' · ') || '—'}</p>
        </div>
      </header>
      <div className="grid-2">
        <div className="stack">
          <DealPanel deal={p.deal} />
          <PriceChart product={p} />
        </div>
        <div className="stack">
          <Panel title="Watch">
            {watches.loading && !watches.data ? <Loading small /> : watches.error ? <Note error={watches.error} /> : (
              <WatchEditor key={watch ? `w${watch.targetPriceCents}` : 'none'} productId={p.id} watch={watch} onChange={watches.reload} primary />
            )}
          </Panel>
          <Listings product={p} reload={reload} />
        </div>
      </div>
    </div>
  );
}

/** Deal verdict panel. `manual` (v0.26): the stats come from prices the user typed, and the copy says so. */
export function DealPanel({ deal, manual = false }: { deal: Deal; manual?: boolean }) {
  const cur = deal.currency;
  const c = deal.current;
  const off = c && deal.listCents && deal.listCents > c.cents ? Math.round((1 - c.cents / deal.listCents) * 100) : null;
  return (
    <Panel title="Deal" focal className="deal">
      <div className="stack">
        <div className="row-between" style={{ alignItems: 'flex-start' }}>
          <div className="stack-sm" style={{ gap: 4, minWidth: 0 }}>
            <BigPrice cents={c?.cents} currency={cur} />
            {c && (
              <span className="row small" style={{ gap: 10 }}>
                <Trunc text={c.retailer} className="muted" />
                <Status label={c.inStock ? 'In stock' : 'Out of stock'} tone={c.inStock ? 'buy' : 'unknown'} />
              </span>
            )}
            {deal.listCents !== null && <span className="mono dim small">list {money(deal.listCents, cur)}{off ? ` · ${off}% off` : ''}</span>}
          </div>
          <div className="stack-sm" style={{ alignItems: 'flex-end', gap: 4 }}>
            <span className="verdict-lg"><VerdictBadge verdict={deal.verdict} /></span>
            <span className="mono dim small">{deal.historyDays} day{deal.historyDays === 1 ? '' : 's'} of history</span>
          </div>
        </div>

        {manual && <p className="small" style={{ margin: 0 }}><span className="badge">Manual</span> Based on prices you entered. Pricekin doesn&apos;t check this one.</p>}
        {deal.verdict === 'unknown' && (manual
          ? <p className="muted small" style={{ margin: 0 }}>Not enough history yet. Add the price each time you see it; after a few weeks of prices Pricekin can call a deal.</p>
          : <p className="muted small" style={{ margin: 0 }}>Not enough history yet. Pricekin needs a few weeks of prices before it calls a deal; it keeps checking in the background.</p>)}

        {deal.fakeSale?.flagged && <p className="note note-error small" style={{ margin: 0 }}><strong>Suspicious discount.</strong> {deal.fakeSale.reason ?? 'The advertised “was” price doesn’t match the history we’ve seen.'}</p>}

        {deal.reasons.length > 0 && (
          <div>
            <h3 className="label">Why</h3>
            <ul className="reasons">{deal.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          </div>
        )}

        <HowScored manual={manual} />

        {deal.percentile365 !== null && (
          <div className="stack-sm" style={{ gap: 6 }}>
            <span className="label">Where today sits in the last year · <span className="mono">{Math.round(deal.percentile365)}th</span> percentile</span>
            <div className="pct-track" role="img" aria-label={`${Math.round(deal.percentile365)}th percentile: cheaper than ${100 - Math.round(deal.percentile365)}% of prices in the last 365 days`}>
              <span className="pct-mark" style={{ left: `${Math.min(100, Math.max(0, deal.percentile365))}%` }} />
            </div>
            <div className="row-between label" aria-hidden><span>Lowest</span><span>Highest</span></div>
          </div>
        )}

        {deal.windows.length > 0 && (
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Scrollable table">
            <table className="mono windows">
              <caption className="sr-only">Price windows</caption>
              <thead><tr><th className="label">Window</th><th className="label">Low</th><th className="label">Median</th><th className="label">High</th><th className="label">Points</th></tr></thead>
              <tbody>
                {deal.windows.map((w) => (
                  <tr key={w.days}><td data-label="Window">{w.days}d</td><td data-label="Low">{money(w.lowCents, cur)}</td><td data-label="Median">{money(w.medianCents, cur)}</td><td data-label="High">{money(w.highCents, cur)}</td><td data-label="Points">{w.points}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {deal.seasonal && <p className="dim small" style={{ margin: 0 }}>Seasonal: {deal.seasonal}</p>}
      </div>
    </Panel>
  );
}

const STATUS_BADGE = { ok: '', blocked: 'badge-wait', gone: 'badge-unknown', error: 'badge-wait', unsupported: 'badge-unknown' } as const;

/** Listing status pill (ok / blocked / gone / error / unsupported). */
export function ListingStatus({ status }: { status: keyof typeof STATUS_BADGE }) {
  return <span className={`badge ${STATUS_BADGE[status]}`}>{status}</span>;
}

/**
 * v0.18 "Check again" for an unsupported (non-Amazon) listing: one more check soon. Its trackers or an admin;
 * anyone else gets Not found.
 */
export function RecheckButton({ listingId, onDone }: { listingId: string; onDone?: () => void }) {
  const { run, busy, error, ok } = useAction();
  if (ok) return <span className="small" role="status">{ok}</span>;
  return (
    <span className="row" style={{ gap: 6 }}>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(async () => {
        await api(`/api/listings/${encodeURIComponent(listingId)}/recheck`, { method: 'POST' });
        onDone?.();
      }, 'Checking it again soon.')}>Check again</button>
      <Note error={error} />
    </span>
  );
}

/**
 * v0.26 "Track this manually instead": a private manual entry prefilled from this listing (title, link, store, last
 * price). The shared listing is left as it is.
 */
export function TrackManuallyButton({ listingId }: { listingId: string }) {
  const router = useRouter();
  const { run, busy, error } = useAction();
  return (
    <span className="row" style={{ gap: 6 }}>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(async () => {
        const e = await api<ManualEntry>('/api/manual', { method: 'POST', body: { fromListingId: listingId } });
        router.push(`/manual/${encodeURIComponent(e.id)}`);
      })}>Track this manually instead</button>
      <Note error={error} />
    </span>
  );
}

function Listings({ product, reload }: { product: ProductPage; reload: () => Promise<void> }) {
  const { deal } = product;
  // v0.30: a store just added waits for its first check
  const waiting = (l: ProductPage['listings'][number]) => l.status === 'ok' && l.lastCheckedAt === null;
  const polling = usePricePoll(product.listings.filter(waiting).map((l) => l.id).join(','), reload);
  const act = useAction();
  // "Check again" only for its trackers or an admin; the two lookups run only when such a listing is on the page
  const retryable = product.listings.some((l) => l.status === 'unsupported' && !AMAZON_RETAILER.test(l.retailer));
  // v0.26: a page that can't be fetched can be tracked by hand instead (its trackers only)
  const failing = product.listings.some((l) => l.status !== 'ok');
  const me = useApi<Me>(retryable ? '/api/me' : null);
  const mine = useApi<MyListingRow[]>(retryable || failing ? '/api/listings?mine' : null);
  const tracks = (id: string) => !!mine.data?.some((m) => m.listingId === id);
  const canRecheck = (id: string) => me.data?.role === 'admin' || !!mine.data?.some((m) => m.listingId === id);
  const row = (l: ProductPage['listings'][number]) => {
    const cheaper = deal.current && deal.otherRetailers.some((o) => o.listingId === l.id && o.cents < deal.current!.cents);
    return (
      <li key={l.id} className={`stack-sm listing ${cheaper ? 'listing-cheaper' : ''}`} style={{ gap: 4 }}>
        <div className="row-between" style={{ flexWrap: 'nowrap' }}>
          <ExtLink url={l.url} className="trunc grow" title={l.retailer}>{l.retailer}</ExtLink>
          <span className="mono nowrap">{money(l.currentCents, deal.currency)}</span>
        </div>
        <div className="row small" style={{ gap: 6 }}>
          <ListingStatus status={l.status} />
          {l.id === deal.current?.listingId && <span className="badge badge-accent">best</span>}
          {cheaper && <span className="badge badge-buy">cheaper</span>}
          {l.inStock === false && <span className="badge">out of stock</span>}
          {l.hadAffiliateTag && <span className="badge" title="Tracking or affiliate parameters removed" aria-description="Tracking or affiliate parameters removed">link cleaned</span>}
        </div>
        {waiting(l)
          ? <span className="small muted row" style={{ gap: 6 }} aria-live="polite">{polling ? <><Spinner /> Getting the price…</> : 'Price check queued; it shows here once the store has been read.'}</span>
          : <span className="dim small mono">checked {when(l.lastCheckedAt, true)}</span>}
        <CheckReason status={l.status} failReason={l.failReason} retailer={l.retailer} currency={product.deal.currency} />
        {l.status === 'unsupported' && !AMAZON_RETAILER.test(l.retailer) && canRecheck(l.id) && <RecheckButton listingId={l.id} />}
        {l.status !== 'ok' && tracks(l.id) && <TrackManuallyButton listingId={l.id} />}
        {l.addedByYou && (
          <button type="button" className="btn-link small wl-self-start" disabled={act.busy} onClick={() => void act.run(async () => {
            await api(`/api/listings/${encodeURIComponent(l.id)}/track`, { method: 'DELETE' });
            await reload();
          }, 'Store removed.')}>Remove this store</button>
        )}
      </li>
    );
  };
  return (
    <Panel title="Retailers" className="retailers">
      <ul className="list">{product.listings.map(row)}</ul>
      <AddStore productId={product.id} onAdded={reload} />
      <FindStores product={product} onAdded={reload} />
      <FindAt product={product} />
      <Note error={act.error} ok={act.ok} />
      {act.dialog}
      {product.externalHistory && (
        <p className="small" style={{ margin: '12px 0 0' }}>
          {/* v0.8: link only — never fetched or embedded. */}
          <a href={safeHref(product.externalHistory.url) ?? undefined} target="_blank" rel="noopener noreferrer nofollow">Amazon price history on camelcamelcamel ↗</a>
        </p>
      )}
    </Panel>
  );
}

/** v0.30 "Add another store": the user says this link sells the same product; it's tracked and checked like any listing. */
function AddStore({ productId, onAdded }: { productId: string; onAdded: () => Promise<void> }) {
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <form
      className="stack-sm add-store"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const url = String(new FormData(form).get('url') ?? '').trim();
        void run(async () => {
          await api(`/api/products/${encodeURIComponent(productId)}/listings`, { method: 'POST', body: { url } });
          form.reset();
          await onAdded();
        }, 'Added. Pricekin is reading the store now.');
      }}
    >
      <div className="inline-form">
        <Field label="Add another store" name="url" type="url" inputMode="url" required placeholder="https://" hint="A link to this same product at another store." />
        <button className="btn btn-sm" disabled={busy}>Add store</button>
      </div>
      <span className="hint">Only you see a store you add here. Paste the store&apos;s own product page.</span>
      <Note error={error} ok={ok} />
      {dialog}
    </form>
  );
}

const RUNNING = new Set<StoreSearch['state']>(['pending', 'searching', 'checking']);
const FAILED: Record<NonNullable<StoreSearch['failReason']>, string> = {
  ai: "The store search didn't work this time. Try again later.",
  search: "Web search wasn't available. Try again later.",
  refused: "The AI wouldn't search for this product.",
  interrupted: 'The search was interrupted. Try again.',
};
// a store key for "already on this product": us.shop.xreal.com and xreal.com are the same store
const storeKey = (host: string) => storeNameOf(`https://${host}`) ?? host;

/**
 * v0.31 "Find other stores" (shown only when an admin turned it on): asks the worker to have Claude look for this
 * product at other stores; Pricekin reads each link itself and lists only pages that match, with their price.
 * Track sends a suggestion through "Add another store" (`POST /api/products/:id/listings`). Suggestions are the
 * caller's alone. Progress is polled every 2 s (paused in a hidden tab) and announced politely.
 */
function FindStores({ product, onAdded }: { product: ProductPage; onAdded: () => Promise<void> }) {
  const base = `/api/products/${encodeURIComponent(product.id)}/find-stores`;
  const status = useApi<FindStoresStatus>(base);
  const [search, setSearch] = useState<StoreSearch | null>(null);
  const start = useAction();
  const track = useAction();
  const cur = search ?? status.data?.latest ?? null;
  const running = !!cur && RUNNING.has(cur.state);
  const curId = cur?.id;
  const reloadStatus = status.reload;

  useEffect(() => {
    if (!running || !curId) return;
    let stop = false;
    const t = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void api<StoreSearch>(`${base}/${encodeURIComponent(curId)}`).then((s) => {
        if (stop) return;
        setSearch(s);
        if (!RUNNING.has(s.state)) void reloadStatus();
      }, () => {});
    }, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [running, curId, base, reloadStatus]);

  if (!status.data?.enabled) return null;
  const have = new Set(product.listings.map((l) => storeKey(l.retailer)));
  const shown = cur?.state === 'done' ? cur.suggestions.filter((x) => !have.has(storeKey(x.retailer))) : [];
  const left = status.data.remainingToday;
  return (
    <div className="stack-sm find-stores">
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn btn-sm" disabled={running || start.busy || left <= 0} onClick={() => void start.run(async () => {
          const { id } = await api<{ id: string }>(base, { method: 'POST' });
          setSearch(await api<StoreSearch>(`${base}/${encodeURIComponent(id)}`));
        })}>Find other stores</button>
        {running && (
          <button type="button" className="btn-link small" onClick={() => void start.run(async () => {
            await api(`${base}/${encodeURIComponent(cur.id)}`, { method: 'DELETE' });
            setSearch(null);
            await status.reload();
          })}>Cancel</button>
        )}
        <span className="hint">{left > 0 ? `${left} look-up${left === 1 ? '' : 's'} left today` : 'No look-ups left today'}</span>
      </div>
      <div aria-live="polite" className="small">
        {cur && running && (
          <span className="muted row" style={{ gap: 6 }}>
            <Spinner /> {cur.state === 'checking' ? `Checking ${cur.found} link${cur.found === 1 ? '' : 's'}… (${cur.checked} of ${cur.found})` : 'Searching stores…'}
          </span>
        )}
        {cur?.state === 'failed' && <span className="muted">{FAILED[cur.failReason ?? 'ai']}</span>}
        {cur?.state === 'done' && !shown.length && <span className="muted">No new stores found. </span>}
        {cur?.state === 'done' && cur.unmatched > 0 && <span className="muted">{cur.unmatched} link{cur.unmatched === 1 ? " didn't" : "s didn't"} match this product.</span>}
      </div>
      {shown.length > 0 && (
        <ul className="list" aria-label="Stores found">
          {shown.map((x) => (
            <li key={x.id} className="stack-sm" style={{ gap: 4 }}>
              <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                <ExtLink url={x.url} className="trunc grow" title={`${x.store} · ${x.url}`}>{x.store}</ExtLink>
                <span className="mono nowrap">{money(x.priceCents, product.deal.currency)}</span>
              </div>
              <div className="row-between small">
                <div className="row" style={{ gap: 6, minWidth: 0 }}>
                  <Trunc text={x.retailer} className="dim mono" />
                  <span className={`badge ${x.inStock ? 'badge-buy' : ''}`}>{x.inStock ? 'in stock' : 'out of stock'}</span>
                  <span className="badge">{x.matchedOn === 'gtin' ? 'same barcode' : x.matchedOn === 'model' ? 'same model' : 'same name'}</span>
                </div>
                <button type="button" className="btn btn-sm" disabled={track.busy} aria-label={`Track ${x.store}`} onClick={() => void track.run(async () => {
                  await api(`/api/products/${encodeURIComponent(product.id)}/listings`, { method: 'POST', body: { url: x.url } });
                  await onAdded();
                }, 'Added. Pricekin is reading the store now.')}>Track</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {shown.length > 0 && <span className="hint">Found by AI and checked by Pricekin. Only you see these.</span>}
      <Note error={start.error ?? track.error} ok={track.ok} />
      {start.dialog}
      {track.dialog}
    </div>
  );
}

/** v0.30 "Find it at": each store's own search for this product, in a new tab. Plain links: nothing is fetched. */
function FindAt({ product }: { product: ProductPage }) {
  const links = findAtLinks(product, product.listings.map((l) => l.retailer));
  if (!links.length) return null;
  return (
    <div className="stack-sm find-at">
      <p className="small" style={{ margin: 0 }}>
        <span className="label">Find it at:</span>{' '}
        {links.map((l, i) => (
          <span key={l.name}>
            {i > 0 && ' · '}
            <a href={l.url} target="_blank" rel="noopener noreferrer nofollow">{l.name} ↗</a>
          </span>
        ))}
      </p>
      <span className="hint">Copy the product link from the store, then paste it above.</span>
    </div>
  );
}

/** Plain-language summary of docs/deal-score.md (the reasons above are its verbatim strings). */
function HowScored({ manual }: { manual: boolean }) {
  return (
    <details className="small muted how-scored">
      <summary className="label">How is this scored?</summary>
      <div className="stack-sm" style={{ marginTop: 8 }}>
        {manual
          ? <p>Pricekin looks at the cheapest in-stock price per day among the prices you entered. Only your prices count; there are no other stores to compare.</p>
          : <p>Pricekin looks at the cheapest in-stock price per day across the stores it tracks for this product.</p>}
        <p><strong>With 30+ days of history:</strong> <em>Good price</em> when today is within 3% of the window low or cheaper than 85% of the year&apos;s prices; <em>Wait</em> when it&apos;s pricier than 60% of them; otherwise <em>Fair</em>.</p>
        <p><strong>With less history:</strong> it leans on the list price and other stores. Another store 5% cheaper means <em>Wait</em>; a 20%+ discount nobody beats means <em>Good price</em>. Often it honestly says <em>Not enough data</em>.</p>
        <p>Another store 5% cheaper, or being out of stock, never rates above <em>Fair</em>. A discount off an inflated list price is flagged.</p>
      </div>
    </details>
  );
}

/** Current price; the cents are a separate span so the gift tag can set them small (screen readers get one string). */
function BigPrice({ cents, currency }: { cents: number | undefined; currency: string }) {
  const text = money(cents, currency);
  const m = /^(.*?)([.,]\d{2})$/.exec(text);
  return (
    <span className="mono deal-price">
      <span className="sr-only">{text}</span>
      <span aria-hidden>{m ? m[1] : text}</span>
      {m && <span className="deal-cents" aria-hidden>{m[2]}</span>}
    </span>
  );
}
