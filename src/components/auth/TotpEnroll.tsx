'use client';
import { useState } from 'react';
import { api } from '../api';
import { Field, Note, useAction } from '../forms';
import { RecoveryCodes } from './CopyButton';
import { QrCode } from '../ui/QrCode';

/**
 * Forced/voluntary TOTP enrollment (H4c): start → otpauth URI + secret → confirm code → recovery codes once.
 * @param next Where "I saved them" goes.
 */
export function TotpEnroll({ next }: { next: string }) {
  const { run, busy, error, dialog } = useAction();
  const [start, setStart] = useState<{ otpauthUri: string; secret: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  if (codes) {
    return (
      <div className="stack">
        <h2>Save your recovery codes</h2>
        <p className="muted">Each code works once if you lose your authenticator. They won&apos;t be shown again.</p>
        <RecoveryCodes codes={codes} />
        <button type="button" className="btn btn-primary" onClick={() => location.assign(next)}>I saved them</button>
      </div>
    );
  }

  if (!start) {
    return (
      <div className="stack">
        <p className="muted">Two-factor sign-in uses an authenticator app (any TOTP app). You&apos;ll get a key to add, then confirm with a 6-digit code.</p>
        <Note error={error} />
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(async () => setStart(await api('/api/auth/totp', { method: 'POST' })))}>
          Get my setup key
        </button>
        {dialog}
      </div>
    );
  }

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const code = String(new FormData(e.currentTarget).get('code') ?? '').trim();
        void run(async () => setCodes((await api<{ recoveryCodes: string[] }>('/api/auth/totp', { method: 'POST', body: { code } })).recoveryCodes));
      }}
    >
      <div className="stack-sm">
        <p className="muted">Scan this code with your authenticator app, or enter the setup key below manually if scanning isn&apos;t possible.</p>
        <QrCode uri={start.otpauthUri} />
      </div>
      <div className="stack-sm">
        <span className="label">Setup key</span>
        <code className="pk-secret mono" data-testid="totp-secret">{start.secret.match(/.{1,4}/g)?.join(' ')}</code>
      </div>
      <div className="stack-sm">
        <span className="label">Or add this URI</span>
        <code className="mono small muted">{start.otpauthUri}</code>
      </div>
      <Field label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required className="input input-mono" />
      <Note error={error} />
      <button className="btn btn-primary" disabled={busy}>Confirm</button>
      {dialog}
    </form>
  );
}
