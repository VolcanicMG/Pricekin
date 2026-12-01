'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AiCard } from '@/lib/ai/cards';
import { api, money, when } from '../api';
import { Note, useAction } from '../forms';
import { ExtLink, ProductImage, Trunc, VerdictBadge } from '../ui';

/**
 * One verified result card (AI search and saved-search suggestions). Every value is our own data; `reason` is the model's
 * plain-text "why", rendered as text (escaped by React) and already capped at 140 chars server-side.
 * `actions` replaces the default Track/Watch button (suggestions pass Track + Dismiss).
 */
export function AiCardView({ card, actions }: { card: AiCard; actions?: ReactNode }) {
  const title = card.productId
    ? <Link prefetch={false} href={`/products/${encodeURIComponent(card.productId)}`} className="clamp-2" title={card.title}>{card.title}</Link>
    : <span className="clamp-2" title={card.title}>{card.title}</span>;
  return (
    <article className="ai-card" aria-label={card.title}>
      <ProductImage imageId={card.imageId} size={64} />
      <div className="stack-sm grow" style={{ gap: 6, minWidth: 0 }}>
        <strong style={{ fontWeight: 600, minWidth: 0 }}>{title}</strong>
        <div className="row" style={{ gap: 8 }}>
          <span className="mono">{money(card.priceCents, card.currency)}</span>
          {card.retailer && <Trunc text={card.retailer} className="dim small ai-retailer" />}
          {card.inStock !== null && <span className={`badge ${card.inStock ? 'badge-buy' : 'badge-wait'}`}>{card.inStock ? 'In stock' : 'Out of stock'}</span>}
          {card.verdict && <VerdictBadge verdict={card.verdict} />}
          {!card.productId && <span className="badge">Not tracked yet</span>}
          {card.newStore && <span className="badge badge-fair" title="No one here tracks this store yet, and it isn't on the admin's trusted list">New store</span>}
        </div>
        {card.ranges.length > 0 && (
          <span className="small muted mono">
            {card.ranges.map((r) => `${r.days}-day ${money(r.lowCents, card.currency)}–${money(r.highCents, card.currency)}`).join(' · ')}
          </span>
        )}
        {card.reason && <p className="small muted clamp-2" style={{ margin: 0 }} title={card.reason}><span className="label">Why </span>{card.reason}</p>}
        {card.checkedAt && <span className="small dim">Checked {when(card.checkedAt, true)}</span>}
        <div className="row" style={{ gap: 8 }}>
          {card.storeUrl ? <ExtLink url={card.storeUrl} className="small">Store page ↗</ExtLink> : null}
          {card.camelUrl && <ExtLink url={card.camelUrl} className="small">Amazon price history ↗</ExtLink>}
          {actions ?? <TrackButton card={card} />}
        </div>
      </div>
    </article>
  );
}

/** Track (a checked page, via POST /api/track) or Watch (a catalog product). The user's choice; the AI never tracks. */
export function TrackButton({ card }: { card: AiCard }) {
  const { run, busy, error, ok } = useAction();
  if (ok) return <span className="small" role="status">{ok}</span>;
  const go = card.productId
    ? () => run(() => api(`/api/watches/${encodeURIComponent(card.productId!)}`, { method: 'PUT', body: { targetPriceCents: null } }), 'Watching')
    : () => run(() => api('/api/track', { method: 'POST', body: { url: card.storeUrl } }), 'Tracking');
  if (!card.productId && !card.storeUrl) return null;
  return (
    <span className="row" style={{ gap: 6 }}>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void go()}>{card.productId ? 'Watch' : 'Track'}</button>
      <Note error={error} />
    </span>
  );
}
