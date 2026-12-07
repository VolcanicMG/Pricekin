'use client';
import { useState } from 'react';
import type { DealStats, PriceHistory } from '@/lib/types';
import { money, useApi, when } from '../api';
import { Note } from '../forms';

const DAY = 86_400_000;
const RANGES = [30, 90, 365] as const;
// Non-best listings: neutral tokens, told apart by dash pattern. Accent is reserved for the best listing.
const STYLES = [
  { color: 'var(--text-2)', dash: undefined },
  { color: 'var(--text-3)', dash: undefined },
  { color: 'var(--text-2)', dash: '5 4' },
  { color: 'var(--text-3)', dash: '2 4' },
];

/** What the chart needs: the deal (currency, best listing, windows) and the series' names. */
type ChartSource = { id: string; deal: DealStats; listings: { id: string; retailer: string }[] };

/**
 * Hand-rolled step-line price history. With `points` (v0.26 manual entries) it charts those instead of fetching
 * the product's history.
 The SVG stretches (`preserveAspectRatio="none"` +
 * non-scaling strokes); all text and markers are HTML positioned in % so they stay legible at any width.
 */
export function PriceChart({ product, points }: { product: ChartSource; points?: PriceHistory['points'] }) {
  const [days, setDays] = useState<(typeof RANGES)[number]>(90);
  const [cursor, setCursor] = useState<number | null>(null);
  const [now] = useState(() => Date.now());
  const fetched = useApi<PriceHistory>(points ? null : `/api/products/${encodeURIComponent(product.id)}/history?days=${days}`);
  const { error, loading } = fetched;
  const data = points ? { points: points.filter((p) => Date.parse(p.at) >= now - days * DAY) } : fetched.data;
  const { deal, listings } = product;
  const cur = deal.currency;

  const pts = data?.points ?? [];
  // Thin history: span the data (min 7 d) instead of an empty 90/365-day axis.
  const first = pts.reduce((m, p) => Math.min(m, Date.parse(p.at)), now);
  const t0 = Math.max(now - days * DAY, Math.min(first - DAY, now - 7 * DAY));
  const median = deal.windows.find((w) => w.days === days)?.medianCents;
  const series = listings
    .map((l) => ({ l, pts: pts.filter((p) => p.listingId === l.id).map((p) => ({ t: Date.parse(p.at), c: p.cents })).sort((a, b) => a.t - b.t) }))
    .filter((s) => s.pts.length);
  const best = deal.current?.listingId;
  let i = 0;
  const styled = series.map((s) => ({ ...s, ...(s.l.id === best ? { color: 'var(--accent-text)', dash: undefined } : STYLES[i++ % STYLES.length]!) }));

  const all = pts.map((p) => p.cents).concat(median ?? []);
  const low = pts.reduce<(typeof pts)[number] | null>((m, p) => (!m || p.cents < m.cents ? p : m), null);
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const pad = Math.max((hi - lo) * 0.1, 100);
  lo -= pad;
  hi += pad;
  const x = (t: number) => ((t - t0) / (now - t0)) * 1000;
  const y = (c: number) => (1 - (c - lo) / (hi - lo)) * 1000;
  const unit = hi - lo > 800 ? 100 : 1;
  const yTicks = [0.15, 0.5, 0.85].map((f) => Math.round((lo + (hi - lo) * f) / unit) * unit);
  const xTicks = [0, 1 / 3, 2 / 3, 1].map((f) => t0 + (now - t0) * f);
  const at = (s: (typeof series)[number], t: number) => s.pts.findLast((p) => p.t <= t)?.c ?? null;
  const step = (s: (typeof series)[number]) =>
    s.pts.map((p, k) => (k === 0 ? `M${x(p.t)} ${y(p.c)}` : `H${x(p.t)} V${y(p.c)}`)).join(' ') + ` H1000`;

  const summary = low
    ? `Price history, ${days} days: low ${money(low.cents, cur)} on ${when(low.at)}, now ${money(deal.current?.cents, cur)}`
    : `Price history, ${days} days: no data`;

  function onKey(e: React.KeyboardEvent) {
    const d = { ArrowLeft: -DAY, ArrowRight: DAY, PageUp: -7 * DAY, PageDown: 7 * DAY }[e.key];
    if (e.key === 'Escape') return setCursor(null);
    if (e.key === 'Home') setCursor(t0);
    else if (e.key === 'End') setCursor(now);
    else if (d) setCursor(Math.min(now, Math.max(t0, (cursor ?? now) + d)));
    else return;
    e.preventDefault();
  }

  return (
    <section className="panel stack-sm chart-panel" aria-labelledby="chart-h">
      <div className="row-between">
        <h2 id="chart-h" className="label" style={{ margin: 0 }}>Price history</h2>
        <div className="row" role="group" aria-label="Range" style={{ gap: 4 }}>
          {RANGES.map((r) => (
            <button key={r} type="button" className={`btn btn-sm ${r === days ? 'btn-ghost' : ''}`} aria-pressed={r === days} onClick={() => { setDays(r); setCursor(null); }}>{r}d</button>
          ))}
        </div>
      </div>
      {error ? <Note error={error} /> : !series.length ? (
        <p className="dim small" role="status">{loading ? 'Loading…' : 'No price points in this range yet.'}</p>
      ) : (
        <>
          <div className="chart">
            <div
              className="chart-plot"
              tabIndex={0}
              role="group"
              aria-label="Price history chart. Arrow keys move the crosshair by a day, Page Up/Down by a week."
              onKeyDown={onKey}
              onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setCursor(t0 + ((e.clientX - r.left) / r.width) * (now - t0)); }}
              onPointerLeave={() => setCursor(null)}
              onBlur={() => setCursor(null)}
            >
              <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" role="img" aria-label={summary}>
                {yTicks.map((c, k) => <line key={k} className="chart-grid" x1={0} x2={1000} y1={y(c)} y2={y(c)} />)}
                {xTicks.slice(1, -1).map((t) => <line key={t} className="chart-grid" x1={x(t)} x2={x(t)} y1={0} y2={1000} />)}
                {median !== undefined && <line className="chart-median" x1={0} x2={1000} y1={y(median)} y2={y(median)} />}
                {styled.map((s) => <path key={s.l.id} d={step(s)} fill="none" stroke={s.color} strokeDasharray={s.dash} className="chart-line" />)}
                {cursor !== null && <line className="chart-cross" x1={x(cursor)} x2={x(cursor)} y1={0} y2={1000} />}
              </svg>
              {yTicks.map((c, k) => <span key={k} className="chart-y mono" style={{ top: `${y(c) / 10}%` }}>{axisMoney(c, cur)}</span>)}
              {median !== undefined && <span className="chart-tag mono" style={{ top: `${y(median) / 10}%` }}>median</span>}
              {low && <span className="chart-low" title={`Low ${money(low.cents, cur)}`} style={{ left: `${x(Date.parse(low.at)) / 10}%`, top: `${y(low.cents) / 10}%` }} />}
              {cursor !== null && (
                <div className={`chart-tip small ${x(cursor) > 600 ? 'chart-tip-left' : ''}`} style={{ left: `${x(cursor) / 10}%` }} aria-live="polite">
                  <div className="mono dim">{when(new Date(cursor).toISOString())}</div>
                  {styled.map((s) => (
                    <div key={s.l.id} className="row-between" style={{ gap: 8, flexWrap: 'nowrap' }}>
                      <span className="trunc" style={{ color: s.color }} title={s.l.retailer}>{s.l.retailer}</span>
                      <span className="mono">{money(at(s, cursor), cur)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="chart-x mono dim">
              {xTicks.map((t) => <span key={t}>{new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>)}
            </div>
          </div>
          <ul className="row small" style={{ listStyle: "none", margin: 0, padding: 0, gap: "4px 12px", width: "100%" }} aria-label="Legend">
            {styled.map((s) => (
              <li key={s.l.id} className="row" style={{ gap: 6, minWidth: 0, maxWidth: '100%', flexWrap: 'nowrap' }}>
                <svg width="18" height="6" aria-hidden style={{ flex: 'none' }}><line x1={0} x2={18} y1={3} y2={3} stroke={s.color} strokeWidth={2} strokeDasharray={s.dash} /></svg>
                <span className="trunc muted" title={s.l.retailer}>{s.l.retailer}</span>
              </li>
            ))}
            {median !== undefined && <li className="dim">- - median {money(median, cur)}</li>}
          </ul>
          <details>
            <summary className="label">Show data</summary>
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Price data" style={{ maxHeight: 280 }}>
              <table>
                <caption className="sr-only">{summary}</caption>
                <thead><tr><th>Date</th><th>Retailer</th><th>Price</th></tr></thead>
                <tbody>
                  {[...pts].sort((a, b) => b.at.localeCompare(a.at)).map((p, k) => (
                    <tr key={k}>
                      <td className="mono">{when(p.at)}</td>
                      <td>{listings.find((l) => l.id === p.listingId)?.retailer ?? '—'}</td>
                      <td className="mono">{money(p.cents, cur)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

/** Axis labels: compact above $10k ("$1.48M") so big prices fit the label gutter. */
function axisMoney(cents: number, currency: string): string {
  if (cents < 1_000_000) return money(cents, currency).replace(/\.00$/, '');
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 2 }).format(cents / 100);
}
