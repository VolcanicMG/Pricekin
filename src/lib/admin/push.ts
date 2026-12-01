import 'server-only';
import { generateVAPIDKeys } from 'web-push';
import { audit } from '@/lib/audit/audit';
import { deleteSecret, getSecret, setSecret } from '@/lib/crypto/secrets';
import { query, tx } from '@/lib/db';
import { putSetting } from './settings';

/** `app_settings.push` (v0.5): wishlist reads the public key from here. */
export type PushSetting = { vapidPublicKey: string };

/** GET /api/admin/push: the current public key, or null when push is off or its private key is gone. */
export async function pushStatus(): Promise<{ vapidPublicKey: string | null }> {
  const [r] = await query<{ value: Partial<PushSetting> }>("select value from app_settings where key = 'push'");
  const pub = typeof r?.value?.vapidPublicKey === 'string' ? r.value.vapidPublicKey : null;
  return { vapidPublicKey: pub && (await getSecret('vapid_private_key')) ? pub : null };
}

/**
 * POST /api/admin/push (no step-up, v0.18) or /api/admin/push/rotate (step-up): generates a VAPID keypair; private key → `app_secrets`,
 * public → `app_settings.push`, one transaction with its audit. Idempotent unless `rotate`
 * (rotation invalidates every existing push subscription).
 */
export async function enablePush(actorId: string, ipPrefix: string, rotate: boolean): Promise<{ vapidPublicKey: string }> {
  const current = await pushStatus();
  if (current.vapidPublicKey && !rotate) return { vapidPublicKey: current.vapidPublicKey };
  return tx(async (c) => {
    await query("select pg_advisory_xact_lock(hashtext('pricekin:push'))", [], c);
    const now = await pushStatus(); // a concurrent enable may have won the lock first
    if (now.vapidPublicKey && !rotate) return { vapidPublicKey: now.vapidPublicKey };
    const { publicKey, privateKey } = generateVAPIDKeys();
    await setSecret('vapid_private_key', privateKey, actorId, { ipPrefix, db: c });
    await putSetting('push', { vapidPublicKey: publicKey } satisfies PushSetting, actorId, c);
    await audit({ action: 'settings.push_enable', actorId, ipPrefix, meta: { rotated: !!current.vapidPublicKey } }, c);
    return { vapidPublicKey: publicKey };
  });
}

/** DELETE /api/admin/push (no step-up, v0.18): removes both halves of the keypair. */
export async function disablePush(actorId: string, ipPrefix: string): Promise<void> {
  await tx(async (c) => {
    await deleteSecret('vapid_private_key', actorId, { ipPrefix, db: c });
    await query("delete from app_settings where key = 'push'", [], c);
    await audit({ action: 'settings.push_disable', actorId, ipPrefix }, c);
  });
}
