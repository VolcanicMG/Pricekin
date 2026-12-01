'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { WebHit, WebSearchResult } from '@/lib/search/web';
import { displayWebUrl, linkableWebUrl } from '@/lib/search/webFilter';
import { api } from '../api';
import { Note, useAction } from '../forms';
import { ExtLink, ProductImage, Trunc } from '../ui';
import { AiCardView, TrackButton } from './AiCards';

const MISS_NOTE: Record<WebHit['why'], string> = {
  amazon: 'Price not available: Pricekin doesn’t read this Amazon store.',
  blocked: 'Price not available: this store blocks automatic checks.',
  failed: "Price not available: we couldn't read a price on this page.",
  unchecked: 'Price not checked: only the top results are checked.',
};

/**
 * v0.21 R1 boundary for a search-found URL nobody checked: a link (nofollow) only to the URL `linkableWebUrl` rebuilds
 * from an allow-listed major retailer's product id (never the search URL); anything else is plain text (host + path).
 */
export function WebUrl({ url }: { url: string }) {
  const href = linkableWebUrl(url);
  const text = displayWebUrl(url);
  if (!href) return <span className="small dim trunc" title={text}>{text}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="small trunc" title={text}>
      Store page ↗
    </a>
  );
}

/**
 * An unverified result: the search result's title (plain text, capped server-side), retailer, why there's no price.
 * Save actions (Add to wishlist, or `pick` for "Use this link") appear only when the URL is linkable, and then save the
 * rebuilt canonical URL; a plain-text result offers none (v0.21 review M2: an unchecked URL never becomes a group's link).
 */
export function WebHitView({ hit, pick }: { hit: WebHit; pick?: (url: string) => ReactNode }) {
  const link = linkableWebUrl(hit.url);
  return (
    <article className="ai-card" aria-label={hit.title}>
      <ProductImage imageId={null} size={64} />
      <div className="stack-sm grow" style={{ gap: 6, minWidth: 0 }}>
        <strong className="clamp-2" style={{ fontWeight: 600, minWidth: 0 }} title={hit.title}>{hit.title}</strong>
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <Trunc text={hit.retailer} className="dim small ai-retailer" />
          <span className="badge">Not checked</span>
        </div>
        <p className="small muted" style={{ margin: 0 }}>{MISS_NOTE[hit.why]}</p>
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <WebUrl url={hit.url} />
          {hit.camelUrl && <ExtLink url={hit.camelUrl} className="small">Amazon price history ↗</ExtLink>}
          {link && (pick ? pick(link) : <AddToWishlist title={hit.title} url={link} />)}
        </div>
      </div>
    </article>
  );
}

/** Adds a result to the viewer's own wishlist (title + URL; the normal `POST /api/items`, which queues tracking). */
export function AddToWishlist({ title, url }: { title: string; url: string }) {
  const { run, busy, error, ok } = useAction();
  if (ok) return <span className="small" role="status">Added · <Link prefetch={false} href="/wishlist">Wishlist</Link></span>;
  return (
    <span className="row" style={{ gap: 6 }}>
      <button type="button" className="btn btn-sm btn-ghost" disabled={busy}
        onClick={() => void run(() => api('/api/items', { method: 'POST', body: { title: title.slice(0, 300), url } }), 'added')}>
        Add to wishlist
      </button>
      <Note error={error} />
    </span>
  );
}

/** "On the web" results: verified cards (our own check) first, then unverified search results, or the trouble note. */
export function WebResultsList({ data, pick }: { data: WebSearchResult; pick?: (url: string) => ReactNode }) {
  if (data.trouble) return <p className="note small" role="status">{data.trouble}</p>;
  if (!data.verified.length && !data.unverified.length) return <p className="small muted" style={{ margin: 0 }}>No product pages found on the web.</p>;
  return (
    <ul className="list panel" style={{ padding: '4px 8px' }} aria-label="Web results">
      {data.verified.map((c) => (
        <li key={c.storeUrl} style={{ padding: 0 }}>
          <AiCardView card={c} actions={pick ? pick(c.storeUrl!) : <><TrackButton card={c} /><AddToWishlist title={c.title} url={c.storeUrl!} /></>} />
        </li>
      ))}
      {data.unverified.map((h) => (
        <li key={h.url} style={{ padding: 0 }}><WebHitView hit={h} pick={pick} /></li>
      ))}
    </ul>
  );
}
