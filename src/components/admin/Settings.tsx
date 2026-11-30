'use client';
import { api, ApiFailure, useApi } from '../api';
import { Note, useAction } from '../forms';
import { Panel } from '../ui';

type Mode = 'invite_only' | 'approval';
type TotpPolicy = 'off' | 'admins' | 'everyone';
const MODES: [Mode, string, string][] = [
  ['invite_only', 'Invite only', 'People join only with an invite link from an admin (or a group invite, which still needs your approval).'],
  ['approval', 'Approval', 'Anyone can request an account; it stays pending until an admin approves it. At most 50 pending, expiring after 7 days.'],
];

const POLICIES: [TotpPolicy, string, string][] = [
  ['off', 'Optional', 'Anyone can turn on two-factor from their account. Nobody is made to.'],
  ['admins', 'Required for admins', 'Recommended. Admins without two-factor can only set it up until they do. Members stay optional.'],
  ['everyone', 'Required for everyone', 'Every account must set up two-factor before using Pricekin.'],
];

/** Registration mode (no open mode), two-factor policy (v0.13) and trusted retailers (v0.6 GTIN trust). */
export function Settings() {
  const s = useApi<{ registrationMode: Mode; trustedRetailers: string[]; totpPolicy: TotpPolicy }>('/api/admin/settings');
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <div className="stack">
    <Panel title="Registration">
      <Note error={s.error} retry={s.reload} />
      {s.data && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const registrationMode = new FormData(e.currentTarget).get('mode') as Mode;
            void run(() => api('/api/admin/settings', { method: 'PATCH', body: { registrationMode } }), 'Saved.');
          }}
        >
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="sr-only">Registration mode</legend>
            {MODES.map(([v, label, help]) => (
              <label key={v} className="check" style={{ alignItems: 'flex-start' }}>
                <input type="radio" name="mode" value={v} defaultChecked={s.data?.registrationMode === v} />
                <span>
                  <strong>{label}</strong>
                  <span className="small muted" style={{ display: 'block' }}>{help}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <Note error={error} ok={ok} />
          <div><button className="btn btn-primary" disabled={busy}>Save</button></div>
        </form>
      )}
      {dialog}
    </Panel>
    {s.data && <TwoFactorPolicy initial={s.data.totpPolicy} />}
    {s.data && <TrustedRetailers initial={s.data.trustedRetailers} />}
    </div>
  );
}

/** `app_settings.totp_policy` (v0.13): whose accounts must enroll TOTP. Takes effect on everyone's next request. */
function TwoFactorPolicy({ initial }: { initial: TotpPolicy }) {
  const { run, busy, error, ok, dialog } = useAction();
  return (
    <Panel title="Two-factor sign-in">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const totpPolicy = new FormData(e.currentTarget).get('totpPolicy') as TotpPolicy;
          void run(() => api('/api/admin/settings', { method: 'PATCH', body: { totpPolicy } }), 'Saved.');
        }}
      >
        <p className="small muted" style={{ margin: 0 }}>
          When required, people who haven&apos;t set up two-factor are sent to set it up and can&apos;t do anything else until they
          do, including anyone already signed in. To require it for admins, turn it on for your own account first.
        </p>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="sr-only">Two-factor requirement</legend>
          {POLICIES.map(([v, label, help]) => (
            <label key={v} className="check" style={{ alignItems: 'flex-start' }}>
              <input type="radio" name="totpPolicy" value={v} defaultChecked={initial === v} />
              <span>
                <strong>{label}</strong>
                <span className="small muted" style={{ display: 'block' }}>{help}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Note error={error} ok={ok} />
        <div><button className="btn btn-primary" disabled={busy}>Save</button></div>
      </form>
      {dialog}
    </Panel>
  );
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** `app_settings.trusted_retailers` (v0.11: hostnames minus one leading www., m. or smile.): stores whose page-scraped GTINs may merge across retailers. */
function TrustedRetailers({ initial }: { initial: string[] }) {
  const { run, busy, error, ok, dialog, setError } = useAction();
  return (
    <Panel title="Trusted retailers">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const raw = String(new FormData(e.currentTarget).get('domains') ?? '');
          const trustedRetailers = [...new Set(raw.split(/[\s,]+/).map((d) => d.trim().toLowerCase().replace(/^(www|m|smile)\./, '')).filter(Boolean))];
          const bad = trustedRetailers.find((d) => !DOMAIN.test(d));
          if (bad) return setError(new ApiFailure('bad_request', `"${bad}" isn't a store hostname like shop.example.com.`, 400));
          void run(() => api('/api/admin/settings', { method: 'PATCH', body: { trustedRetailers } }), 'Saved.');
        }}
      >
        <p className="small muted" style={{ margin: 0 }}>
          A barcode (GTIN) scraped from a store&apos;s page only matches products at that same store, so a page can&apos;t attach itself to
          another retailer&apos;s product. List stores you trust to report barcodes honestly; their GTINs merge across retailers.
        </p>
        <div className="field">
          <label className="label" htmlFor="f-domains">Store hostnames, one per line</label>
          <textarea id="f-domains" name="domains" className="textarea input-mono" defaultValue={initial.join('\n')} placeholder="shop.example.com" spellCheck={false} />
        </div>
        <Note error={error} ok={ok} />
        <div><button className="btn btn-primary" disabled={busy}>Save</button></div>
      </form>
      {dialog}
    </Panel>
  );
}
