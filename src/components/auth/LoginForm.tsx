'use client';
import { useState } from 'react';
import { api, ApiFailure, errorText } from '../api';
import { Field } from '../forms';
import { hasShare } from '../wishlist/share';

/** Login-specific error text: pending/locked/bad-credentials get their own words. */
function loginError(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.code === 'pending_approval') return "Your account is waiting for an admin's approval.";
    if (e.code === 'locked') return 'Too many failed attempts. Sign-in from this network is locked for a while — try again later or ask an admin.';
    if (e.code === ('totp_code_required' as string)) return 'Enter the 6-digit code from your authenticator app.';
    if (e.status === 401) return 'Email, password or code is incorrect.';
  }
  return errorText(e);
}

/** /login: password (+ optional TOTP code) or the recovery-code path. */
export function LoginForm() {
  const [recovery, setRecovery] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError(null);
    try {
      if (recovery) await api('/api/auth/recovery', { method: 'POST', body: { email: f.email, password: f.password, recoveryCode: f.recoveryCode?.trim() } });
      else await api('/api/auth/login', { method: 'POST', body: { email: f.email, password: f.password, ...(f.code ? { code: f.code.trim() } : {}) } });
      // hard nav loads the new session
      location.assign(hasShare() ? '/gifts?view=mine' : '/tracking');
    } catch (err) {
      if (err instanceof ApiFailure && err.code === ('totp_code_required' as string)) setShowCode(true);
      setError(loginError(err));
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <h1>{recovery ? 'Use a recovery code' : 'Sign in'}</h1>
      <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required />
      {recovery ? (
        <Field label="Recovery code" name="recoveryCode" autoComplete="off" spellCheck={false} required className="input input-mono" />
      ) : showCode ? (
        <Field label="Authenticator code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} className="input input-mono" autoFocus />
      ) : null}
      {error && <p role="alert" className="note note-error">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <div className="row-between small">
        {!recovery && !showCode && <button type="button" className="pk-linkbtn" onClick={() => setShowCode(true)}>Use authenticator code</button>}
        <button type="button" className="pk-linkbtn" onClick={() => { setRecovery(!recovery); setError(null); }}>
          {recovery ? 'Back to normal sign-in' : 'Use a recovery code'}
        </button>
      </div>
      <p className="small muted">New here? <a href="/signup">Request an account</a></p>
    </form>
  );
}
