'use client';
import { useState } from 'react';
import type { AiConfig, AiProvider, SecretStatus } from '@/lib/types';
import { api, useApi } from '../api';
import { Field, Note, useAction } from '../forms';
import { Panel } from '../ui';
import { SecretRow } from './Integrations';

/** AI provider, key (secret ai_key, AAD-bound to the provider), model, caps, connection test. */
export function Ai() {
  const cfg = useApi<AiConfig>('/api/admin/ai');
  const secrets = useApi<SecretStatus[]>('/api/admin/secrets');
  const key = secrets.data?.find((s) => s.name === 'ai_key');
  return (
    <div className="stack">
      <Note error={cfg.error ?? secrets.error} retry={() => Promise.all([cfg.reload(), secrets.reload()])} />
      {cfg.data && <AiForm initial={cfg.data} keySet={!!key?.configured} onSaved={cfg.reload} />}
      <Panel title="API key">
        <p className="small muted">The key is sealed to the selected provider: after changing provider, enter the key again.</p>
        {secrets.data && <SecretRow name="ai_key" label="AI API key" status={key} onChanged={secrets.reload} />}
      </Panel>
      <ItemTypes />
    </div>
  );
}

function AiForm({ initial, keySet, onSaved }: { initial: AiConfig; keySet: boolean; onSaved: () => void }) {
  const [provider, setProvider] = useState<AiProvider | null>(initial.provider);
  const canList = !!initial.provider && provider === initial.provider && keySet;
  const models = useApi<{ models: string[] }>(canList ? '/api/admin/ai/models' : null);
  const { run, busy, error, ok, dialog } = useAction();
  const test = useAction();
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const list = models.data?.models ?? [];
  const modelOptions = initial.model && !list.includes(initial.model) ? [initial.model, ...list] : list;

  return (
    <Panel title="AI provider">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body: AiConfig = {
            provider,
            model: provider === initial.provider ? String(f.get('model') ?? '') || null : null,
            // empty = no limit (0)
            dailyPerUser: Number(f.get('dailyPerUser') || 0),
            dailyGlobal: Number(f.get('dailyGlobal') || 0),
          };
          void run(async () => { await api('/api/admin/ai', { method: 'PUT', body }); onSaved(); }, 'Saved.');
        }}
      >
        <div className="field">
          <label className="label" htmlFor="f-provider">Provider</label>
          <select id="f-provider" className="select" value={provider ?? ''} onChange={(e) => setProvider((e.target.value || null) as AiProvider | null)}>
            <option value="">Off</option>
            <option value="anthropic">Anthropic</option>
            <option value="openai">OpenAI</option>
          </select>
        </div>
        {provider !== initial.provider && provider && <p className="note small">Save, then re-enter the API key below: keys are tied to their provider.</p>}
        {provider && (
          <div className="field">
            <label className="label" htmlFor="f-model">Model</label>
            <select id="f-model" name="model" className="select" defaultValue={initial.model ?? ''} disabled={!canList}>
              <option value="">{canList ? (models.loading ? 'Loading models…' : 'Choose a model') : 'Save provider and key first'}</option>
              {modelOptions.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            {models.error ? <Note error={models.error} retry={models.reload} /> : null}
          </div>
        )}
        <div className="pk-2col">
          <Field label="Daily per user (optional)" name="dailyPerUser" type="number" min={0} defaultValue={initial.dailyPerUser || ''} placeholder="No limit" className="input mono" />
          <Field label="Daily global (optional)" name="dailyGlobal" type="number" min={0} defaultValue={initial.dailyGlobal || ''} placeholder="No limit" className="input mono" />
        </div>
        <p className="small muted" style={{ margin: 0 }}>Daily limits on AI calls are optional: leave them empty for no limit.</p>
        <Note error={error} ok={ok} />
        <div className="row">
          <button className="btn btn-primary" disabled={busy}>Save</button>
          <button type="button" className="btn" disabled={test.busy || !canList} onClick={() => test.run(async () => setResult(await api('/api/admin/ai/test', { method: 'POST' })))}>
            Test connection
          </button>
          {result && (result.ok ? <span className="badge badge-buy">Connected</span> : <><span className="badge badge-wait">Failed</span>{result.error && <span className="small muted" role="status">{result.error}</span>}</>)}
        </div>
        {result && !result.ok && result.error && <p role="alert" className="note note-error small">{result.error}</p>}
        <Note error={test.error} />
      </form>
      {dialog}
      {test.dialog}
    </Panel>
  );
}

/** v0.17 admin toggle "Use AI to guess item types" (default off; step-up on save). */
function ItemTypes() {
  const cfg = useApi<{ enabled: boolean }>('/api/admin/ai/item-types');
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <Panel title="Item types">
      <div className="stack-sm">
        {cfg.data && (
          <label className="check">
            <input type="checkbox" role="switch" checked={cfg.data.enabled} disabled={busy}
              onChange={(e) => { const enabled = e.target.checked; void run(async () => cfg.setData(await api('/api/admin/ai/item-types', { method: 'PUT', body: { enabled } })), 'Saved.'); }} />
            <span>Use AI to guess item types</span>
          </label>
        )}
        <p className="small muted" style={{ margin: 0 }}>
          With this on, wishlist item titles are sent to the AI provider to guess each item&apos;s type. Guesses count toward any daily AI limits you set,
          and a type someone picked by hand is never replaced.
        </p>
        <Note error={cfg.error ?? error} ok={ok} />
      </div>
      {dialog}
    </Panel>
  );
}
