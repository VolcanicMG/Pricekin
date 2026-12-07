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

/** Amazon links get the camelcamelcamel history link as an extra (a plain link, never fetched). v0.22: their price is checked like any store's. */
export function AmazonNote({ url }: { url: string | null }) {
  const camel = url ? camelUrlFor(url) : null;
  if (!camel) return null;
  return (
    <p className="small muted" style={{ margin: 0 }}>
      <ExtLink url={camel}>Amazon price history on camelcamelcamel ↗</ExtLink>
    </p>
  );
}

/** Product image from our own store (S2); never a remote URL. */
export function ProductImage({ imageId, size = 64 }: { imageId: string | null | undefined; size?: number }) {
  const style = { width: size, height: size, flex: 'none' as const, borderRadius: 8, border: '1px solid var(--line)', background: 'var(--bg)', objectFit: 'contain' as const };
  // eslint-disable-next-line @next/next/no-img-element -- images.unoptimized; served by /api/images (S2)
  if (imageId) return <img src={`/api/images/${encodeURIComponent(imageId)}`} alt="" width={size} height={size} style={style} />;
  // Same-size placeholder (a gift glyph) so lists don't jump when an image is missing.
  return (
    <div aria-hidden style={{ ...style, display: 'grid', placeItems: 'center', color: 'var(--text-3)', background: 'var(--bg-3)' }}>
      <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="8" width="18" height="4" rx="1" />
        <path d="M5 12v8h14v-8M12 8v12M12 8c-1.5-3-5-3.5-5-1.5S10 8 12 8zm0 0c1.5-3 5-3.5 5-1.5S14 8 12 8z" />
      </svg>
    </div>
  );
}

/** Empty-state block. */
/** v0.30: first-load placeholder: spinner + text, announced politely. */
export function Loading({ small = false, text = 'Loading…' }: { small?: boolean; text?: string }) {
  return <p className={`loading${small ? ' small' : ''}`} role="status" style={{ margin: 0 }}><Spinner /> {text}</p>;
}

/** v0.30: the one loading spinner (CSS only; a still dot under reduced motion). Decorative: pair it with text. */
export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
