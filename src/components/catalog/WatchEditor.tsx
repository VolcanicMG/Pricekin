'use client';
import { useState } from 'react';
import type { Watch } from '@/lib/types';
import { api, ApiFailure, money, toCents } from '../api';
import { ConfirmButton, Note, useAction } from '../forms';
import { Status } from '../ui';

/**
 * Target-price watch for one product: PUT /api/watches/:productId to set, DELETE to remove.
 * Empty target = alert on any drop. Calls `onChange` after a successful write so the caller reloads.
 */
export function WatchEditor({ productId, watch, onChange, primary }: { productId: string; watch: Watch | undefined; onChange: () => void; primary?: boolean }) {
  const [target, setTarget] = useState(watch?.targetPriceCents != null ? (watch.targetPriceCents / 100).toFixed(2) : '');
  const { run, busy, error, ok, dialog, setError } = useAction();
  const id = `target-${productId}`;

  function save(e: React.FormEvent) {
    e.preventDefault();
    const cents = target.trim() ? toCents(target) : null;
    if (target.trim() && cents === null) return setError(new ApiFailure('bad_request', 'Enter a price like 249.99.', 400));
    void run(async () => {
      await api(`/api/watches/${encodeURIComponent(productId)}`, { method: 'PUT', body: { targetPriceCents: cents } });
      onChange();
    }, watch ? 'Target saved.' : 'Watching.');
  }

  return (
    <form className="stack-sm" onSubmit={save}>
      {watch && (
        <div className="row-between">
          <Status label={watch.armed ? 'Armed' : 'Not armed'} tone={watch.armed ? 'accent' : 'unknown'} live={watch.armed} />
          <span className="mono small muted">{watch.targetPriceCents === null ? 'any drop' : `≤ ${money(watch.targetPriceCents)}`}</span>
        </div>
      )}
      <div className="row" style={{ alignItems: 'flex-end', gap: 8 }}>
        <div className="field grow" style={{ flexBasis: 120 }}>
          <label className="label" htmlFor={id}>Target price</label>
          <input id={id} className="input input-mono" inputMode="decimal" placeholder="any drop" value={target} onChange={(e) => setTarget(e.target.value)} />
        </div>
        <button className={primary ? 'btn btn-primary' : 'btn btn-sm'} disabled={busy}>{watch ? 'Save' : 'Watch'}</button>
        {watch && (
          <ConfirmButton confirm="Remove" disabled={busy} onConfirm={() => void run(async () => {
            await api(`/api/watches/${encodeURIComponent(productId)}`, { method: 'DELETE' });
            onChange();
          }, 'Watch removed.')}>Remove</ConfirmButton>
        )}
      </div>
      <Note error={error} ok={ok} />
      {dialog}
    </form>
  );
}
