'use client';
import { api, useApi } from '../api';
import { ConfirmButton, Note, useAction } from '../forms';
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
    </div>
  );
}
