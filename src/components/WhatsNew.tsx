'use client';
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { safeHref } from '@/lib/http/safeHref';
import type { Release, Segment } from '@/lib/whatsNew';

// Last version whose notes this browser opened; per browser, never sent anywhere. `memo` covers blocked storage.
const SEEN_KEY = 'pk_whats_new_seen';
const SEEN_EVENT = 'pk-whats-new-seen';
let memo: string | null = null;
const readSeen = () => {
  try { return localStorage.getItem(SEEN_KEY); } catch { return memo; }
};
const writeSeen = (v: string) => {
  memo = v;
  try { localStorage.setItem(SEEN_KEY, v); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(SEEN_EVENT));
};
const subscribe = (cb: () => void) => {
  window.addEventListener('storage', cb);
  window.addEventListener(SEEN_EVENT, cb);
  return () => { window.removeEventListener('storage', cb); window.removeEventListener(SEEN_EVENT, cb); };
};

const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** One bullet's segments as React elements (never HTML); links only through safeHref. */
function Inline({ segs }: { segs: Segment[] }) {
  return (
    <>
      {segs.map((s, i) => {
        if (s.t === 'bold') return <strong key={i}>{s.v}</strong>;
        if (s.t === 'code') return <code key={i}>{s.v}</code>;
        if (s.t === 'link') {
          const href = safeHref(s.href);
          return href ? <a key={i} href={href} target="_blank" rel="noopener noreferrer nofollow">{s.v}</a> : <Fragment key={i}>{s.v}</Fragment>;
        }
        return <Fragment key={i}>{s.v}</Fragment>;
      })}
    </>
  );
}

/**
 * Sidebar foot: "v0.28.0 · What's new". A dot shows until this browser opens the current version's notes.
 * The collapsed rail shows only an icon (label in aria-label + the rail tooltip). Opens a modal with every release.
 */
export function WhatsNew({ version, releases, rail }: { version: string; releases: Release[]; rail: boolean }) {
  const seen = useSyncExternalStore(subscribe, readSeen, () => version);
  const unseen = seen !== version;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && ref.current && !ref.current.open) ref.current.showModal();
  }, [open]);
  const label = `What's new in v${version}${unseen ? ' (unread)' : ''}`;
  const show = () => {
    setOpen(true);
    writeSeen(version);
  };

  return (
    <>
      <div className="side-ver">
        <span className="mono side-ver-num">v{version}</span>
        <span className="side-ver-sep" aria-hidden>·</span>
        <button type="button" className="side-news" aria-label={label} data-tip={rail ? label : undefined} onClick={show}>
          <svg className="side-news-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
            <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
          </svg>
          <span className="side-news-label">What&apos;s new</span>
          {unseen && <span className="side-news-dot" aria-hidden />}
        </button>
        {open && (
        <dialog ref={ref} className="news-dialog" aria-labelledby="news-title" onClose={() => setOpen(false)}>
          <div className="row-between news-head">
            <h2 id="news-title" style={{ margin: 0 }}>What&apos;s new</h2>
            <button type="button" className="btn btn-sm" onClick={() => ref.current?.close()}>Close</button>
          </div>
          <div className="news-body stack">
            {releases.length === 0 && <p className="muted">No release notes yet.</p>}
            {releases.map((r) => (
              <section key={r.version} aria-labelledby={`news-${r.version}`} className="stack-sm">
                <h3 id={`news-${r.version}`} className="news-rel">
                  <span className="mono">v{r.version}</span> <span className="dim small">{fmtDate(r.date)}</span>
                  {r.version === version && <span className="badge badge-accent">current</span>}
                </h3>
                {r.sections.map((s) => (
                  <div key={s.type}>
                    <h4 className="label news-sec">{s.type}</h4>
                    <ul className="news-list">
                      {s.items.map((it, i) => <li key={i}><Inline segs={it} /></li>)}
                    </ul>
                  </div>
                ))}
              </section>
            ))}
          </div>
        </dialog>
        )}
      </div>
    </>
  );
}
