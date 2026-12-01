import 'server-only';
import { generateVAPIDKeys } from 'web-push';
import { audit } from '@/lib/audit/audit';
import { getSecret, setSecret } from '@/lib/crypto/secrets';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { putSetting } from './settings';

/**
 * `app_settings.push` (v0.5): wishlist reads the public key from here. v0.18: `disabled` stops sending (and hides the
 * key from `GET /api/notifications/vapid-key`) while the keypair and every device's subscription stay.
 */
export type PushSetting = { vapidPublicKey: string; disabled?: true };

/** GET /api/admin/push: whether push is sending, and the public key while a usable keypair exists (on or off). */
export async function pushStatus(): Promise<{ enabled: boolean; vapidPublicKey: string | null }> {
  const [r] = await query<{ value: Partial<PushSetting> }>("select value from app_settings where key = 'push'");
  const pub = typeof r?.value?.vapidPublicKey === 'string' ? r.value.vapidPublicKey : null;
  const key = pub && (await getSecret('vapid_private_key')) ? pub : null;
  return { enabled: !!key && r?.value?.disabled !== true, vapidPublicKey: key };
}

/**
 * POST /api/admin/push (no step-up, v0.18) turns sending on, reusing the existing keypair so devices keep their
 * subscriptions; it generates one only when none exists. POST /api/admin/push/rotate (step-up) always replaces the
 * pair (private key → `app_secrets`, public → `app_settings.push`), which invalidates every subscription. One
 * transaction with its audit; idempotent unless `rotate`. Generating a pair writes a secret, so it needs a fresh
 * step-up (C5) even on the plain enable path when no usable pair exists yet.
 * @param steppedUp Whether the caller's session has a fresh step-up.
 * @throws HttpError step_up_required when a new pair would be generated without a fresh step-up.
 */
export async function enablePush(actorId: string, ipPrefix: string, rotate: boolean, steppedUp: boolean): Promise<{ enabled: true; vapidPublicKey: string }> {
  return tx(async (c) => {
    await query("select pg_advisory_xact_lock(hashtext('pricekin:push'))", [], c);
    const now = await pushStatus(); // read under the lock: a concurrent enable may have won it first
    if (now.vapidPublicKey && !rotate) {
      if (!now.enabled) {
        await putSetting('push', { vapidPublicKey: now.vapidPublicKey } satisfies PushSetting, actorId, c);
        await audit({ action: 'settings.push_enable', actorId, ipPrefix, meta: { rotated: false } }, c);
      }
      return { enabled: true, vapidPublicKey: now.vapidPublicKey };
    }
    if (!steppedUp) throw new HttpError('step_up_required');
    const { publicKey, privateKey } = generateVAPIDKeys();
    await setSecret('vapid_private_key', privateKey, actorId, { ipPrefix, db: c });
    await putSetting('push', { vapidPublicKey: publicKey } satisfies PushSetting, actorId, c);
    await audit({ action: 'settings.push_enable', actorId, ipPrefix, meta: { rotated: !!now.vapidPublicKey } }, c);
    return { enabled: true, vapidPublicKey: publicKey };
  });
}

/** DELETE /api/admin/push (no step-up, v0.18): stops sending. The keypair and subscriptions stay; idempotent. */
export async function disablePush(actorId: string, ipPrefix: string): Promise<void> {
  await tx(async (c) => {
    await query("select pg_advisory_xact_lock(hashtext('pricekin:push'))", [], c);
    const now = await pushStatus();
    if (!now.enabled || !now.vapidPublicKey) return;
    await putSetting('push', { vapidPublicKey: now.vapidPublicKey, disabled: true } satisfies PushSetting, actorId, c);
    await audit({ action: 'settings.push_disable', actorId, ipPrefix }, c);
  });
}
