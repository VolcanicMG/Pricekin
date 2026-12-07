'use client';
import { useMemo, useState } from 'react';
import type { Me, MySession } from '@/lib/types';
import { api, ApiFailure, lastAdmin, useApi, when } from '../api';
import { ConfirmButton, Field, Note, useAction } from '../forms';
import { Empty, Loading, Panel, Trunc } from '../ui';
import { RecoveryCodes } from '../auth/CopyButton';
import { ThemeToggle } from '../ThemeToggle';
import type { ThemePref } from '@/lib/theme';

/** /account: profile, appearance, sessions, two-factor, password, delete. `theme` is the server-read preference. */
export function Account({ theme }: { theme: ThemePref }) {
  const me = useApi<Me>('/api/me');
  if (me.error) return <Note error={me.error} />;
  if (!me.data) return <Loading />;
  return (
    <div className="stack">
      <h1>Account</h1>
      <Profile me={me.data} onSaved={me.reload} />
      <Panel title="Appearance">
        <ThemeToggle initial={theme} />
      </Panel>
      <Sessions />
      <TwoFactor me={me.data} onChanged={me.reload} />
      <Password totp={me.data.totpEnabled} />
      <DeleteAccount />
    </div>
  );
}

function Profile({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  const zones = useMemo(() => {
    const z = Intl.supportedValuesOf('timeZone');
    return z.includes(me.tz) ? z : [me.tz, ...z];
  }, [me.tz]);
  return (
    <Panel title="Profile">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void run(async () => {
            const [bm, bd] = [String(f.get('bMonth') ?? ''), String(f.get('bDay') ?? '')];
            if (!bm !== !bd) throw new ApiFailure('bad_request', 'Pick both the month and the day of your birthday, or neither.', 400);
            await api('/api/me', {
              method: 'PATCH',
              body: { displayName: f.get('displayName'), tz: f.get('tz'), birthday: bm ? `${bm}-${bd}` : null, birthdayShared: f.get('bShared') === 'on' },
            });
            onSaved();
          }, 'Saved.');
        }}
      >
        <div className="stack-sm">
          <span className="label">Email</span>
          <Trunc text={me.email} className="mono small" />
        </div>
        <Field label="Display name" name="displayName" defaultValue={me.displayName} required maxLength={80} />
        <div className="field">
          <label className="label" htmlFor="f-tz">Time zone</label>
          <select id="f-tz" name="tz" className="select" defaultValue={me.tz}>
            {zones.map((z) => <option key={z} value={z}>{z}</option>)}
          </select>
        </div>
        <Birthday me={me} />
        <Note error={error} ok={ok} />
        <div><button className="btn" disabled={busy}>Save profile</button></div>
      </form>
      {dialog}
    </Panel>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString(undefined, { month: 'long' }));
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** v0.30 Birthday: month + day only (no year, no age), optional; and whether group members see it. */
function Birthday({ me }: { me: Me }) {
  const [month, setMonth] = useState(me.birthday?.slice(0, 2) ?? '');
  const [dayV, setDay] = useState(me.birthday?.slice(3) ?? '');
  const days = month ? DAYS_IN[Number(month) - 1]! : 31;
  return (
    <fieldset className="wl-fieldset stack-sm">
      <legend className="label">Birthday (optional)</legend>
      <div className="row" style={{ gap: 8 }}>
        <label className="sr-only" htmlFor="f-bmonth">Birthday month</label>
        <select id="f-bmonth" name="bMonth" className="select" value={month} onChange={(e) => { setMonth(e.target.value); if (Number(dayV) > (DAYS_IN[Number(e.target.value) - 1] ?? 31)) setDay(''); }}>
          <option value="">Month</option>
          {MONTHS.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
        </select>
        <label className="sr-only" htmlFor="f-bday">Birthday day</label>
        <select id="f-bday" name="bDay" className="select" value={dayV} onChange={(e) => setDay(e.target.value)}>
          <option value="">Day</option>
          {Array.from({ length: days }, (_, i) => String(i + 1).padStart(2, '0')).map((d) => <option key={d} value={d}>{Number(d)}</option>)}
        </select>
        {(month || dayV) && <button type="button" className="btn btn-sm" onClick={() => { setMonth(''); setDay(''); }}>Clear</button>}
      </div>
      <label className="check">
        <input type="checkbox" name="bShared" defaultChecked={me.birthday ? me.birthdayShared : true} />
        Show my birthday to people in my groups
      </label>
      <span className="hint">No year is stored. It always shows on your own Gifts calendar{month === '02' && dayV === '29' ? '; in other years it shows on Feb 28' : ''}.</span>
    </fieldset>
  );
}

function Sessions() {
  const list = useApi<MySession[]>('/api/me/sessions');
  const { run, error, dialog } = useAction();
  return (
    <Panel title="Sessions">
      <Note error={list.error ?? error} />
      {list.data?.length === 0 && <Empty>No sessions.</Empty>}
      <ul className="list">
        {list.data?.map((s) => (
          <li key={s.id} className="row-between">
            <div className="grow stack-sm" style={{ gap: 2 }}>
              <div className="row" style={{ gap: 8 }}>
                <Trunc text={s.ua ?? 'Unknown device'} className="grow" />
                {s.current && <span className="badge badge-accent">Current</span>}
              </div>
              <span className="small dim mono">
                {s.ipPrefix ?? '—'} · last seen {when(s.lastSeenAt, true)}
              </span>
            </div>
            {!s.current && (
              <button type="button" className="btn btn-sm" onClick={() => run(async () => { await api(`/api/me/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); await list.reload(); })}>
                Revoke
              </button>
            )}
          </li>
        ))}
      </ul>
      {dialog}
    </Panel>
  );
}

function TwoFactor({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const { run, busy, error, ok, dialog } = useAction();
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <Panel title="Two-factor sign-in">
      <div className="stack">
        <div className="row">
          {me.totpEnabled ? <span className="badge badge-buy">On</span> : <span className="badge badge-unknown">Off</span>}
          <span className="small muted">
            {me.totpEnabled ? 'Sign-in asks for a code from your authenticator app.' : 'Add an authenticator app for a second sign-in step.'}
          </span>
        </div>
        {me.totpEnabled ? (
          <>
            <p className="small muted">
              You have single-use recovery codes from when you enrolled. Regenerating replaces all of them.
            </p>
            {codes && <RecoveryCodes codes={codes} />}
            <div className="row">
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run(async () => setCodes((await api<{ recoveryCodes: string[] }>('/api/auth/recovery-codes', { method: 'POST' })).recoveryCodes), 'New recovery codes — save them now, they won’t be shown again.')}>
                Regenerate recovery codes
              </button>
              {me.totpRequired ? (
                <span className="small muted">Required by your admin</span>
              ) : (
                <ConfirmButton confirm="Turn off two-factor" disabled={busy} onConfirm={() => run(async () => { await api('/api/auth/totp', { method: 'DELETE' }); setCodes(null); onChanged(); }, 'Two-factor is off.')}>
                  Turn off
                </ConfirmButton>
              )}
            </div>
          </>
        ) : (
          <div><a className="btn" href="/account/totp">Set up two-factor</a></div>
        )}
        <Note error={error} ok={ok} />
      </div>
      {dialog}
    </Panel>
  );
}

function Password({ totp }: { totp: boolean }) {
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <Panel title="Password">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
          void run(async () => {
            await api('/api/auth/password', { method: 'POST', body: { currentPassword: f.currentPassword, newPassword: f.newPassword, ...(f.code ? { code: f.code.trim() } : {}) } });
            form.reset();
          }, 'Password changed. Your other sessions were signed out.');
        }}
      >
        <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" required />
        <Field label="New password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} hint="At least 12 characters." />
        {totp && <Field label="Authenticator code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} className="input input-mono" />}
        <Note error={error} ok={ok} />
        <div><button className="btn" disabled={busy}>Change password</button></div>
      </form>
      {dialog}
    </Panel>
  );
}

function DeleteAccount() {
  const { run, busy, error, dialog } = useAction();
  return (
    <Panel title="Delete account">
      <p className="small muted">
        Your account is anonymized, not erased: your email and name are removed, your wishlist items are taken down, and you leave every group.
        Gifts you grabbed for others stay on their lists, credited to &ldquo;Former member&rdquo;. This can&apos;t be undone.
      </p>
      <Note error={error} />
      <ConfirmButton
        confirm="Delete my account"
        disabled={busy}
        onConfirm={() => run(async () => {
          await api('/api/me', { method: 'DELETE' }).catch(lastAdmin);
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- session is gone; hard nav
          location.assign('/login');
        })}
      >
        Delete account
      </ConfirmButton>
      {dialog}
    </Panel>
  );
}
