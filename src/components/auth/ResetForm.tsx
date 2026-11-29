'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Field, Note, useAction } from '../forms';

/** /reset#token: admin-issued single-use reset link. Token is read from the fragment, then dropped from history. */
export function ResetForm() {
  const token = useRef('');
  const [missing, setMissing] = useState(false);
  const [done, setDone] = useState(false);
  const { run, busy, error } = useAction();

  useEffect(() => {
    if (token.current) return;
    token.current = decodeURIComponent(location.hash.slice(1));
    history.replaceState(null, '', location.pathname);
    if (!token.current) setMissing(true);
  }, []);

  if (missing) return <p role="alert" className="note note-error">This reset link is incomplete. Ask an admin for a new one.</p>;
  if (done) {
    return (
      <div className="stack" role="status">
        <p className="muted">Password changed. Sign in with your new password.</p>
        <a className="btn btn-primary" href="/login">Sign in</a>
      </div>
    );
  }
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const newPassword = String(new FormData(e.currentTarget).get('newPassword'));
        void run(async () => {
          await api('/api/auth/password', { method: 'POST', body: { token: token.current, newPassword } });
          setDone(true);
        });
      }}
    >
      <Field label="New password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} hint="At least 12 characters." />
      <Note error={error} />
      <button className="btn btn-primary" disabled={busy}>Set password</button>
    </form>
  );
}
