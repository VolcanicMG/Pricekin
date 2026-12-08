'use client';
import { useState } from 'react';
import type { AiAdminView, AiModel } from '@/lib/types';
import { api, useApi } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Panel, Status } from '../ui';

/** Web push (N1): POST /api/admin/push generates (rotate: POST /api/admin/push/rotate, step-up) the VAPID keypair server-side; the private key is never shown. */
export function Integrations() {
  const push = useApi<{ enabled: boolean; vapidPublicKey: string | null }>('/api/admin/push');
  const { run, busy, error, ok, dialog } = useAction();
  const on = !!push.data?.enabled;
  // v0.18: on/off need no step-up; only rotation (which signs every device out) asks for the password
  const act = (path: string, method: 'POST' | 'DELETE', done: string) =>
    void run(async () => {
      await api(path, { method });
      await push.reload();
    }, done);
  return (
    <div className="stack">
      <Panel title="Push notifications">
        <p className="small muted">Pricekin generates its own push keys. Turning push on lets members get alerts on their devices. Turning it off only pauses sending: devices stay signed up and get alerts again when you turn it back on. Rotating the keys signs every device out of push.</p>
        <Note error={push.error} retry={push.reload} />
        {push.data && (
          <div className="stack-sm">
            <Status label={on ? 'Push is on' : 'Push is off'} tone={on ? 'buy' : 'unknown'} />
            {push.data.vapidPublicKey && <span className="trunc mono small dim" title={push.data.vapidPublicKey}>Public key {push.data.vapidPublicKey}</span>}
            <div className="row" style={{ gap: 8 }}>
              {!on && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => act('/api/admin/push', 'POST', 'Push is on.')}>Turn on push</button>}
              {push.data.vapidPublicKey && <ConfirmButton className="btn btn-sm" confirm="Rotate keys" disabled={busy} onConfirm={() => act('/api/admin/push/rotate', 'POST', 'Keys rotated. Members need to turn push on again.')}>Rotate keys</ConfirmButton>}
              {on && <ConfirmButton confirm="Turn off push" disabled={busy} onConfirm={() => act('/api/admin/push', 'DELETE', 'Push is off. Devices stay signed up.')}>Turn off</ConfirmButton>}
            </div>
          </div>
        )}
        <Note error={error} ok={ok} />
        {dialog}
      </Panel>
      <AiStoreSearch />
    </div>
  );
}

const MODELS: { id: AiModel; label: string }[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best results)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest)' },
];
const TEST_ERRORS: Record<string, string> = {
  not_configured: 'Set an API key first.',
  auth: 'The API key was refused.',
  rate_limited: 'Anthropic is rate-limiting this key. Try again later.',
  bad_request: 'Anthropic refused the request (is this model available to your key?).',
  overloaded: 'Anthropic is overloaded. Try again later.',
  unavailable: "Couldn't reach Anthropic.",
  bad_response: 'Anthropic sent an unexpected answer.',
};

/** v0.31 "Find other stores": toggle (off by default), model, country, daily limits, the write-only `ai_key`, and a Test call. All changes need step-up and are audited. */
function AiStoreSearch() {
  const cfg = useApi<AiAdminView>('/api/admin/ai');
  const save = useAction();
  const key = useAction();
  const test = useAction();
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const c = cfg.data;
  return (
    <Panel title="AI store search">
      <div className="stack">
        <p className="small muted" style={{ margin: 0 }}>
          Adds <strong>Find other stores</strong> to product pages: Claude searches the web for other stores selling the product, then Pricekin reads each
          link itself and shows only pages that match with a price. Members confirm each store before it&apos;s tracked. Only the product&apos;s title, brand,
          model, barcode and the stores already shown are sent to Anthropic; nothing about people, wishlists or gifts.
        </p>
        <p className="small muted" style={{ margin: 0 }}>
          Cost, paid to Anthropic with your key: each look-up is one Claude call with up to 5 web searches ($10 per 1,000 searches, plus tokens). Roughly
          $0.10–0.30 per look-up on Opus 5.5, $0.05–0.15 on Sonnet 5.5 and $0.03–0.06 on Haiku 5.5. Estimates; your Anthropic console has the real figures.
        </p>
        <Note error={cfg.error} retry={cfg.reload} />
        {c && (
          <form
            key={JSON.stringify(c)}
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const body = {
                enabled: f.get('enabled') === 'on',
                model: String(f.get('model')),
                country: String(f.get('country') ?? '').trim().toUpperCase(),
                perUserDay: Number(f.get('perUserDay') || 0),
                perInstanceDay: Number(f.get('perInstanceDay') || 0),
              };
              void save.run(async () => cfg.setData(await api<AiAdminView>('/api/admin/ai', { method: 'PUT', body })), 'Saved.');
            }}
          >
            <div className="row-between">
              <label className="check">
                <input type="checkbox" role="switch" name="enabled" defaultChecked={c.enabled} />
                <span>Turn on Find other stores</span>
              </label>
              <Status label={c.enabled && c.keySet ? 'On' : c.enabled ? 'On, but no API key' : 'Off'} tone={c.enabled && c.keySet ? 'buy' : 'unknown'} />
            </div>
            <div className="pk-2col">
              <div className="field">
                <label className="label" htmlFor="f-ai-model">Model</label>
                <select id="f-ai-model" name="model" className="select" defaultValue={c.model}>
                  {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </div>
              <Field label="Shoppers' country" id="f-ai-country" name="country" defaultValue={c.country} required minLength={2} maxLength={2} pattern="[A-Za-z]{2}"
                className="input input-mono" hint="Two letters, e.g. US, GB, CA. Search results favour stores there." />
            </div>
            <div className="pk-2col">
              <Field label="Look-ups per member per day" id="f-ai-user" name="perUserDay" type="number" min={0} max={100} required defaultValue={c.perUserDay} className="input mono" />
              <Field label="Look-ups per day, everyone" id="f-ai-all" name="perInstanceDay" type="number" min={0} max={1000} required defaultValue={c.perInstanceDay} className="input mono"
                hint={`${c.usedToday} in the last 24 hours.`} />
            </div>
            <Note error={save.error} ok={save.ok} />
            <div className="row">
              <button className="btn btn-primary" disabled={save.busy}>Save</button>
              <button type="button" className="btn" disabled={test.busy || !c.keySet} onClick={() => void test.run(async () => setResult(await api('/api/admin/ai/test', { method: 'POST' })))}>Test</button>
              <span aria-live="polite" className="row" style={{ gap: 6 }}>
                {result && (result.ok ? <span className="badge badge-buy">Works</span> : <span className="badge badge-wait">Failed</span>)}
              </span>
            </div>
            {result && !result.ok && <p role="alert" className="note note-error small">{TEST_ERRORS[result.error ?? ''] ?? TEST_ERRORS.unavailable}</p>}
            <Note error={test.error} />
          </form>
        )}
        {c && (
          <form
            className="stack-sm"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const value = String(new FormData(form).get('value') ?? '');
              void key.run(async () => {
                await api('/api/admin/ai/key', { method: 'PUT', body: { value } });
                form.reset();
                setResult(null);
                await cfg.reload();
              }, 'Key saved.');
            }}
          >
            <div className="row-between">
              <strong>Anthropic API key</strong>
              <Status label={c.keySet ? 'Set' : 'Not set'} tone={c.keySet ? 'buy' : 'unknown'} />
            </div>
            <div className="pk-secret-row">
              <Field label={c.keySet ? 'Replace API key' : 'API key'} id="f-ai-key" name="value" type="password" autoComplete="new-password" spellCheck={false} required
                hint="Stored encrypted; it can't be shown again." />
              <div className="row" style={{ gap: 6 }}>
                <button className="btn btn-sm" disabled={key.busy}>Save key</button>
                {c.keySet && (
                  <ConfirmButton confirm="Remove key" disabled={key.busy} onConfirm={() => void key.run(async () => { await api('/api/admin/ai/key', { method: 'DELETE' }); setResult(null); await cfg.reload(); }, 'Key removed.')}>
                    Remove
                  </ConfirmButton>
                )}
              </div>
            </div>
            <Note error={key.error} ok={key.ok} />
          </form>
        )}
      </div>
      {save.dialog}
      {key.dialog}
      {test.dialog}
    </Panel>
  );
}
