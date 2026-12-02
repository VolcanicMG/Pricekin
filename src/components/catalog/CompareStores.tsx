'use client';
import { useState } from 'react';
import type { CompareResult, CompareRow } from '@/lib/search/compare';
import { api, money } from '../api';
import { Note, useAction } from '../forms';
import { ExtLink, VerdictBadge } from '../ui';

const TIER_LABEL = { exact: 'Exact', likely: 'Likely', possible: 'Possible' } as const;
const TIER_HINT = {
  exact: 'Same barcode (GTIN), or same brand and part number',
  likely: 'Same brand and model number',
  possible: 'Could be a different product or variant',
} as const;

const DISCLOSURE = 'Sends this product’s title and identifiers (barcode, brand, model) to search engines through this server’s SearXNG.';

/** "+$12.00" / "−$3.50" / "same" against the product's current best price. */
function diffText(cents: number | null, currency: string): string {
  if (cents === null) return '—';
  if (cents === 0) return 'same';
  return `${cents > 0 ? '+' : '−'}${money(Math.abs(cents), currency)}`;
}

/**
 * v0.23 "Compare stores" for one product: runs only on click (a POST that spends web-search budget), then shows the
 * same product at other stores (Exact/Likely; the cheapest in stock highlighted) and, collapsed, other results that
 * may be a different product. "Add this store" attaches an Exact/Likely page to this product (`POST /api/track`).
 * Render it only when web search is on. `compact` (wishlist items) keeps the privacy line in the button's tooltip only.
 */
export function CompareStores({ productId, onAttached, compact = false }: { productId: string; onAttached?: () => void; compact?: boolean }) {
  const [data, setData] = useState<CompareResult | null>(null);
  const find = useAction();
  const load = () => void find.run(async () => setData(await api<CompareResult>(`/api/products/${encodeURIComponent(productId)}/compare`, { method: 'POST', body: {} })));

  if (!data) {
    return (
      <div className="stack-sm compare">
        <span className="row" style={{ gap: 8 }}>
          <button type="button" className="btn btn-sm" disabled={find.busy} onClick={load} title={DISCLOSURE}>{find.busy ? 'Comparing stores…' : 'Compare stores'}</button>
          {find.busy && <span className="dim small" role="status">Searching and checking store pages, up to a minute.</span>}
        </span>
        {!compact && <span className="hint">{DISCLOSURE}</span>}
        <Note error={find.error} />
      </div>
    );
  }
  const none = !data.matches.length && !data.others.length;
  return (
    <section className="stack-sm compare" aria-label="Store comparison">
      {data.trouble && <p className="note small" role="status" style={{ margin: 0 }}>{data.trouble}</p>}
      {!data.trouble && none && <p className="small muted" style={{ margin: 0 }}>No other store pages for this product turned up. Stores you already track it at are left out.</p>}
      {data.matches.length > 0 && <CompareTable rows={data.matches} productId={productId} onAttached={onAttached} />}
      {!none && !data.matches.length && <p className="small muted" style={{ margin: 0 }}>No store page clearly matched this product.</p>}
      {data.others.length > 0 && (
        <details className="compare-others">
          <summary className="small">Other results ({data.others.length}), may be a different product</summary>
          <ul className="list">
            {data.others.map((r) => (
              <li key={r.url} className="stack-sm" style={{ gap: 2 }}>
                <div className="row-between" style={{ flexWrap: 'nowrap' }}>
                  <ExtLink url={r.url} className="trunc grow small" title={r.retailer}>{r.retailer}</ExtLink>
                  <span className="mono nowrap small">{money(r.priceCents, r.currency)}</span>
                </div>
                <span className="small muted clamp-2 compare-title" title={r.title}>{r.title}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <span className="row" style={{ gap: 8 }}>
        <button type="button" className="btn btn-sm btn-ghost" disabled={find.busy} onClick={load}>{find.busy ? 'Comparing stores…' : 'Compare again'}</button>
        <Note error={find.error} />
      </span>
    </section>
  );
}

function CompareTable({ rows, productId, onAttached }: { rows: CompareRow[]; productId: string; onAttached?: () => void }) {
  return (
    <div className="table-wrap">
      <table className="compare-table">
        <caption className="sr-only">This product at other stores</caption>
        <thead>
          <tr><th className="label">Store</th><th className="label">Price</th><th className="label">Stock</th><th className="label">Match</th><th className="label">Deal</th><th className="label">vs best</th><th><span className="sr-only">Actions</span></th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.url} className={r.cheapest ? 'compare-cheapest' : undefined}>
              <td data-label="Store" className="compare-store">
                <span className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                  <span className="row" style={{ gap: 6, flexWrap: 'nowrap', minWidth: 0 }}>
                    <ExtLink url={r.url} className="trunc" title={r.retailer}>{r.retailer}</ExtLink>
                    {r.cheapest && <span className="badge badge-buy nowrap">Cheapest</span>}
                  </span>
                  <span className="small dim clamp-2 compare-title" title={r.title}>{r.title}</span>
                </span>
              </td>
              <td data-label="Price" className="mono nowrap">{money(r.priceCents, r.currency)}</td>
              <td data-label="Stock" className="nowrap">{r.inStock ? 'In stock' : 'Out of stock'}</td>
              <td data-label="Match"><span className={`badge ${r.tier === 'exact' ? 'badge-accent' : ''}`} title={TIER_HINT[r.tier]}>{TIER_LABEL[r.tier]}</span></td>
              <td data-label="Deal">{r.verdict ? <VerdictBadge verdict={r.verdict} /> : <span className="dim small">No history</span>}</td>
              <td data-label="vs best" className={`mono nowrap ${r.diffCents !== null && r.diffCents < 0 ? 'compare-less' : ''}`}>{diffText(r.diffCents, r.currency)}</td>
              <td className="compare-action"><AddStore url={r.url} productId={productId} onAttached={onAttached} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Attaches the page to this product; the server re-checks the page and the match before writing anything. */
function AddStore({ url, productId, onAttached }: { url: string; productId: string; onAttached?: () => void }) {
  const { run, busy, error, ok } = useAction();
  if (ok) return <span className="small" role="status">Added</span>;
  return (
    <span className="stack-sm" style={{ gap: 4, minWidth: 0 }}>
      <button type="button" className="btn btn-sm nowrap" disabled={busy} onClick={() => void run(async () => {
        await api('/api/track', { method: 'POST', body: { url, productId } });
        onAttached?.();
      }, 'added')}>{busy ? 'Adding…' : 'Add this store'}</button>
      <Note error={error} />
    </span>
  );
}
