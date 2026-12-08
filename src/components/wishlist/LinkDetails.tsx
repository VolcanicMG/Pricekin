'use client';
import { useRef, useState, type RefObject } from 'react';
import { storeNameOf } from '@/lib/ingest/cleanUrl';
import type { LinkPreview } from '@/lib/types';
import { api, ApiFailure, money } from '../api';
import { failReasonText } from '../catalog/CheckReason';
import { ProductImage, Spinner, Trunc } from '../ui';

const POLL_MS = 1500;
const GIVE_UP_MS = 20_000;
const WHERE_MAX = 100;

type Filled = { name: 'title' | 'estimateStore'; label: string; before: string };
type State =
  | { s: 'idle' }
  | { s: 'offer'; url: string; host: string }
  | { s: 'loading'; url: string; host: string }
  | { s: 'done'; host: string; filled: Filled[]; preview: Extract<LinkPreview, { state: 'ready' }> }
  | { s: 'failed'; host: string; reason: string };

const field = (form: HTMLFormElement | null, name: string) => form?.elements.namedItem(name) as HTMLInputElement | null;
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason); }, { once: true });
});

/**
 * v0.30 "Fill in details from <store>?" for the item form's Link field. A pasted (or entered, then left) link is
 * offered once; Fill in asks the worker to read the page (`/api/listings/preview`) and fills only empty fields
 * (title, and Where while it still holds the automatic store name), with Undo. "Where" gets the link's store name
 * at once, no fetch, whenever it's empty. Nothing the user typed is overwritten; the page data is plain text.
 * @param formRef The item form (fields are uncontrolled, so this reads and sets them by name).
 * @param initialUrl The saved link when editing: not offered again until it changes.
 */
export function useLinkDetails(formRef: RefObject<HTMLFormElement | null>, initialUrl: string) {
  const [st, setSt] = useState<State>({ s: 'idle' });
  const offered = useRef(initialUrl);
  const autoWhere = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const consider = (raw: string) => {
    const url = raw.trim();
    const host = storeNameOf(url);
    if (!host) return;
    const where = field(formRef.current, 'estimateStore');
    // the store name needs no fetch: fill an empty Where (or our own earlier guess) right away
    if (where && (where.value.trim() === '' || where.value === autoWhere.current)) {
      where.value = host.slice(0, WHERE_MAX);
      autoWhere.current = where.value;
    }
    if (url === offered.current) return;
    offered.current = url;
    abort.current?.abort();
    setSt({ s: 'offer', url, host });
  };

  const fill = async (url: string, host: string) => {
    const ac = new AbortController();
    abort.current = ac;
    setSt({ s: 'loading', url, host });
    let shown = false;
    try {
      const { ticket } = await api<{ ticket: string; store: string | null }>('/api/listings/preview', { method: 'POST', body: { url } });
      const start = Date.now();
      let p: LinkPreview = { state: 'pending', store: host };
      while (p.state === 'pending' && Date.now() - start < GIVE_UP_MS) {
        await sleep(POLL_MS, ac.signal);
        p = await api<LinkPreview>(`/api/listings/preview?t=${encodeURIComponent(ticket)}`);
      }
      if (ac.signal.aborted) return;
      if (p.state === 'pending') return setSt({ s: 'failed', host, reason: "Couldn't read that page in time. Fill it in yourself; Pricekin keeps trying for the price once you add it." });
      if (p.state === 'failed') return setSt({ s: 'failed', host, reason: `${failReasonText('error', p.failReason, host) ?? "Couldn't read that page."} Fill it in yourself.` });
      const form = formRef.current;
      const filled: Filled[] = [];
      const put = (name: Filled['name'], label: string, value: string | null | undefined, ok: (cur: string) => boolean) => {
        const el = field(form, name);
        if (!el || !value || !ok(el.value)) return;
        filled.push({ name, label, before: el.value });
        el.value = value.slice(0, el.maxLength > 0 ? el.maxLength : undefined);
      };
      put('title', 'title', p.title, (cur) => cur.trim() === '');
      // Where: ours to set while it still holds the automatic store name (listed so Undo clears it too)
      const where = field(form, 'estimateStore');
      if (where && autoWhere.current !== null && where.value === autoWhere.current) {
        filled.push({ name: 'estimateStore', label: 'where', before: '' });
        where.value = (p.store ?? where.value).slice(0, WHERE_MAX);
        autoWhere.current = where.value;
      }
      setSt({ s: 'done', host, filled, preview: p });
      shown = true;
      // the picture is stored by a follow-up job: a few more looks, then the card keeps its placeholder
      for (let i = 0; i < 6 && p.state === 'ready' && p.imagePending && !ac.signal.aborted; i++) {
        await sleep(POLL_MS, ac.signal);
        const q = await api<LinkPreview>(`/api/listings/preview?t=${encodeURIComponent(ticket)}`);
        if (q.state !== 'ready') break;
        p = q;
        if (q.imageId) setSt((cur) => (cur.s === 'done' ? { ...cur, preview: q } : cur));
      }
    } catch (e) {
      if (ac.signal.aborted || shown) return;
      setSt({ s: 'failed', host, reason: e instanceof ApiFailure && e.code === 'rate_limited' ? 'Too many link look-ups for now. Fill it in yourself.' : "Couldn't read that page. Fill it in yourself." });
    }
  };

  const undo = (filled: Filled[]) => {
    for (const f of filled) {
      const el = field(formRef.current, f.name);
      if (el) el.value = f.before;
    }
    setSt({ s: 'idle' });
  };

  const panel = (() => {
    switch (st.s) {
      case 'idle':
        return null;
      case 'offer':
        return (
          <div className="link-details row" role="group" aria-label="Fill in from the link">
            <span className="grow" style={{ minWidth: 0 }}>Fill in details from <Trunc as="strong" text={st.host} />?</span>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void fill(st.url, st.host)}>Fill in</button>
            <button type="button" className="btn btn-sm" onClick={() => setSt({ s: 'idle' })}>No thanks</button>
          </div>
        );
      case 'loading':
        return (
          <div className="link-details row" aria-live="polite" aria-busy="true">
            <span className="loading grow" style={{ minWidth: 0 }}><Spinner /> <Trunc text={`Getting details from ${st.host}…`} /></span>
            <button type="button" className="btn btn-sm" onClick={() => { abort.current?.abort(); setSt({ s: 'idle' }); }}>Cancel</button>
          </div>
        );
      case 'failed':
        return <p className="small muted link-details-note" role="status">{st.reason}</p>;
      case 'done': {
        const p = st.preview;
        return (
          <div className="link-details row" role="status">
            <ProductImage imageId={p.imageId} size={44} />
            <span className="grow stack-sm" style={{ minWidth: 0, gap: 2 }}>
              <Trunc text={p.title} className="small" />
              <span className="small muted">
                {p.priceCents !== null ? `${money(p.priceCents)}${p.inStock === false ? ' · out of stock' : ''} at ${st.host}` : `At ${st.host}`}
                {' · '}{st.filled.length ? `Filled in: ${st.filled.map((f) => f.label).join(', ')}` : 'Nothing to fill in: you already did'}
              </span>
            </span>
            {st.filled.length > 0 && <button type="button" className="btn btn-sm" onClick={() => undo(st.filled)}>Undo</button>}
          </div>
        );
      }
    }
  })();

  return {
    /** Link field handlers: paste (read after the value lands) and leaving the field. */
    urlProps: {
      onPaste: (e: React.ClipboardEvent<HTMLInputElement>) => {
        const el = e.currentTarget;
        setTimeout(() => consider(el.value), 0);
      },
      onBlur: (e: React.FocusEvent<HTMLInputElement>) => consider(e.currentTarget.value),
    },
    panel,
    /** A share from the phone: fill empty Title/Link, then make the usual fill-in offer for the link. */
    prefill: (title: string, url: string | null) => {
      const form = formRef.current;
      const put = (name: string, v: string) => {
        const el = field(form, name);
        if (el && v && !el.value.trim()) el.value = v.slice(0, el.maxLength > 0 ? el.maxLength : undefined);
      };
      put('title', title);
      if (url) {
        put('url', url);
        consider(url);
      }
      form?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    },
    /** After the add form saves and clears. */
    reset: () => {
      abort.current?.abort();
      offered.current = '';
      autoWhere.current = null;
      setSt({ s: 'idle' });
    },
  };
}
