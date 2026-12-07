'use client';
import { useState } from 'react';
import { api, ApiFailure, errorText } from '../api';
import { Field } from '../forms';

/**
 * Signup form; `inviteToken` comes from /invite. Group-invite signups land as `pending` until an admin approves.
 * `needsInvitePassword` (v0.27 account invites) adds the admin-set invite password, checked with the signup itself.
 */
export function SignupForm({ inviteToken, groupName, needsInvitePassword = false }: { inviteToken?: string; groupName?: string; needsInvitePassword?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<'active' | 'pending' | null>(null);

  if (status === 'pending') {
    return (
      <div className="stack" role="status">
        <h2>Waiting for approval</h2>
        <p className="muted">Your account was created and is waiting for an admin to approve it. You can sign in once it&apos;s approved.</p>
        <a className="btn" href="/login">Go to sign in</a>
      </div>
    );
  }
  if (status === 'active') {
    return (
      <div className="stack" role="status">
        <h2>Account created</h2>
        <p className="muted">You can sign in now.</p>
        <a className="btn btn-primary" href="/login">Sign in</a>
      </div>
    );
  }

  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
        setBusy(true);
        setError(null);
        try {
          const r = await api<{ status: 'active' | 'pending' }>('/api/auth/signup', {
            method: 'POST',
            body: { email: f.email, displayName: f.displayName, password: f.password, ...(inviteToken ? { inviteToken } : {}), ...(needsInvitePassword ? { invitePassword: f.invitePassword } : {}) },
          });
          setStatus(r.status);
        } catch (err) {
          setError(err instanceof ApiFailure && err.code === 'invalid_invite'
            ? (needsInvitePassword ? "That invite password isn't right, or the invite is no longer valid. Check it with whoever invited you." : 'Signing up needs a valid invite link from an admin or group.')
            : err instanceof ApiFailure && (err.code === 'locked' || err.code === 'rate_limited') ? 'Too many tries. Wait a while, then try again.' : errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {groupName && <p className="muted small">Joining a group from an invite: an admin approves new accounts before you can sign in.</p>}
      {needsInvitePassword && <Field label="Invite password" name="invitePassword" type="text" autoComplete="one-time-code" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={128} hint="The password whoever invited you gave you." />}
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Display name" name="displayName" autoComplete="nickname" required maxLength={80} />
      <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength={12} hint="At least 12 characters." />
      {error && <p role="alert" className="note note-error">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>Create account</button>
      <p className="small muted">Already have an account? <a href="/login">Sign in</a></p>
    </form>
  );
}
