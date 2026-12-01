import type { ReactNode } from 'react';
import type { Verdict } from '@/lib/types';
import { safeHref } from '@/lib/http/safeHref';
import { camelUrlFor } from '@/lib/ingest/cleanUrl';

/** Single-line text that ellipsizes and shows the full string on hover (overflow rule). */
export function Trunc({ text, as: Tag = 'span', className = '' }: { text: string; as?: 'span' | 'h1' | 'h2' | 'h3' | 'strong'; className?: string }) {
  return (
    <Tag className={`trunc ${className}`} title={text}>
      {text}
    </Tag>
  );
}

/** Bordered surface. `focal` adds the accent glow for the one thing per screen that matters. */
export function Panel({ title, actions, focal, children, className = '' }: { title?: string; actions?: ReactNode; focal?: boolean; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${focal ? 'panel-focal' : ''} ${className}`} aria-label={title}>
      {(title || actions) && (
        <header>
          {title && <h2 className="label" style={{ margin: 0 }}>{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

const VERDICT_LABEL: Record<Verdict, string> = { buy: 'Good price', fair: 'Fair price', wait: 'Wait', unknown: 'Not enough data' };

/** Deal verdict pill. */
export function VerdictBadge({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`badge badge-${verdict}`}>
      <span className="dot" aria-hidden />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

/** Labelled status dot (`● LIVE`). */
export function Status({ label, tone = 'accent', live }: { label: string; tone?: 'accent' | 'buy' | 'fair' | 'wait' | 'unknown'; live?: boolean }) {
  return (
    <span className="label row" style={{ gap: 6, color: `var(--${tone}-text)`, flexWrap: 'nowrap', alignItems: 'baseline' }}>
      <span className={`dot ${live ? 'dot-live' : ''}`} aria-hidden style={{ alignSelf: 'center' }} />
      <span style={{ color: 'var(--text-2)' }}>{label}</span>
    </span>
  );
}

/** External link for any stored/scraped URL: only via safeHref (H10), never followed for ranking. */
export function ExtLink({ url, children, className, title }: { url: string | null; children: ReactNode; className?: string; title?: string }) {
  const href = url ? safeHref(url) : null;
  if (!href) return <span className={className} title={title}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" className={className} title={title}>
      {children}
    </a>
  );
}

/** v0.18: Amazon product links are never price-checked; says so, with the camelcamelcamel history link (never fetched). */
export function AmazonNote({ url }: { url: string | null }) {
  const camel = url ? camelUrlFor(url) : null;
  if (!camel) return null;
  return (
    <p className="small muted" style={{ margin: 0 }}>
      Amazon blocks automatic price checks. <ExtLink url={camel}>Price history on camelcamelcamel ↗</ExtLink>
    </p>
  );
}

/** Product image from our own store (S2); never a remote URL. */
export function ProductImage({ imageId, size = 64 }: { imageId: string | null | undefined; size?: number }) {
  const style = { width: size, height: size, flex: 'none' as const, borderRadius: 8, border: '1px solid var(--line)', background: 'var(--bg)', objectFit: 'contain' as const };
  // eslint-disable-next-line @next/next/no-img-element -- images.unoptimized; served by /api/images (S2)
  return imageId ? <img src={`/api/images/${encodeURIComponent(imageId)}`} alt="" width={size} height={size} style={style} /> : <div aria-hidden style={style} />;
}

/** Empty-state block. */
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
