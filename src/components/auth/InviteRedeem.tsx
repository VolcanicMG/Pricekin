'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, ApiFailure, errorText } from '../api';
import { Trunc } from '../ui';
import { SignupForm } from './SignupForm';

type Redeem = { kind: 'account' | 'group'; groupName?: string; needsAccount: boolean; needsPassword?: true };
type State = { phase: 'loading' } | { phase: 'error'; text: string } | { phase: 'ok'; token: string; r: Redeem };

/** /invite#token: the token rides in the fragment (never sent in a URL), is POSTed, then dropped from history. */
export function InviteRedeem() {
  const [state, setState] = useState<State>({ phase: 'loading' });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = decodeURIComponent(location.hash.slice(1));
    history.replaceState(null, '', location.pathname);
    void (async () => {
      try {
        if (!token) throw new ApiFailure('invalid_invite', 'missing', 400);
        setState({ phase: 'ok', token, r: await api<Redeem>('/api/invites/redeem', { method: 'POST', body: { token } }) });
      } catch (e) {
        setState({ phase: 'error', text: e instanceof ApiFailure && e.code === 'invalid_invite' ? 'This invite link is invalid, expired or already used. Ask whoever sent it for a new one.' : errorText(e) });
      }
    })();
  }, []);

  if (state.phase === 'loading') return <p className="muted" role="status">Checking your invite…</p>;
  if (state.phase === 'error') return <p role="alert" className="note note-error">{state.text}</p>;
  const { r, token } = state;
  if (!r.needsAccount) {
    return r.kind === 'group' ? (
      <div className="stack" role="status">
        <p className="muted">You joined</p>
        <Trunc as="h2" text={r.groupName ?? 'the group'} />
        <Link prefetch={false} className="btn btn-primary" href="/gifts?view=groups">Go to your groups</Link>
      </div>
    ) : (
      <div className="stack" role="status">
        <p className="muted">You&apos;re already signed in, so this account invite isn&apos;t needed.</p>
        <a className="btn" href="/tracking">Continue</a>
      </div>
    );
  }
  return (
    <div className="stack">
      {r.kind === 'group' && r.groupName ? (
        <p className="muted">You&apos;re invited to <strong>{r.groupName}</strong>. Create an account to join.</p>
      ) : (
        <p className="muted">You&apos;re invited to Pricekin. Create your account.</p>
      )}
      <SignupForm inviteToken={token} needsInvitePassword={!!r.needsPassword} groupName={r.kind === 'group' ? (r.groupName ?? '') : undefined} />
    </div>
  );
}
