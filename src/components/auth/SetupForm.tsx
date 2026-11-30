'use client';
import { useEffect } from 'react';
import type { SetupStatus } from '@/lib/types';
import { api, useApi } from '../api';
import { Field, Note, useAction } from '../forms';

/** First-run admin creation (setup token from the server log). Bounces to /login once setup is done. */
export function SetupForm() {
  const status = useApi<SetupStatus>('/api/setup/status');
  const { run, busy, error } = useAction();

  useEffect(() => {
    if (status.data && !status.data.needsSetup) location.replace('/login');
  }, [status.data]);

  if (status.loading || status.data?.needsSetup === false) return <p className="muted" role="status">Checking setup…</p>;
  if (status.error) return <Note error={status.error} />;
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
        void run(async () => {
          await api('/api/setup', { method: 'POST', body: { token: f.token?.trim(), email: f.email, displayName: f.displayName, password: f.password } });
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard nav picks up the new session cookie
          location.assign('/admin');
        });
      }}
    >
      <Field label="Setup token" name="token" type="password" autoComplete="off" spellCheck={false} required className="input input-mono" hint="Printed in the server log on first boot." />
      <Field label="Email" name="email" type="email" autoComplete="username" required />
      <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80} />
      <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength={12} hint="At least 12 characters." />
      <Note error={error} />
      <button className="btn btn-primary" disabled={busy}>Create admin</button>
    </form>
  );
}
