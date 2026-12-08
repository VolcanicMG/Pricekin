import 'server-only';
import { generateRequestDetails } from 'web-push';
import { getSecret } from '@/lib/crypto/secrets';
import { query, tx } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { obj, str } from '@/lib/http/validate';
import { safeFetch } from '@/lib/net/safeFetch';
import type { NotificationKind, NotificationPayloads } from '@/lib/types';

/** A notification's kind + payload, still discriminated. */
type KindPayload = { [K in NotificationKind]: { kind: K; payload: NotificationPayloads[K] } }[NotificationKind];

const MAX_SUBS = 10;
const TEXT_MAX = 200;

/** N1 push-service allowlist: https, port 443, these hosts only. */
export function isAllowedEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  const h = u.hostname;
  return (
    u.protocol === 'https:' &&
    u.port === '' &&
    !u.username &&
    !u.password &&
    (h === 'fcm.googleapis.com' || h === 'updates.push.services.mozilla.com' || h.endsWith('.push.apple.com') || h.endsWith('.notify.windows.com'))
  );
}

const b64urlLen = (s: string, n: number) => /^[A-Za-z0-9_-]+$/.test(s) && Buffer.from(s, 'base64url').length === n;

const keysBody = obj({ p256dh: str({ max: 128 }), auth: str({ max: 64 }) });
/** POST /api/notifications/push-subscribe body (a browser `PushSubscription.toJSON()` minus `expirationTime`). */
export const subscribeBody = obj({ endpoint: str({ min: 1, max: 2048 }), keys: keysBody });
export const unsubscribeBody = obj({ endpoint: str({ min: 1, max: 2048 }) });

/**
 * Saves a push subscription (N1): allowlisted https endpoint, a 65-byte uncompressed P-256 point,
 * a 16-byte auth secret, ≤10 per user. An endpoint another user owns gets the same success and
 * changes nothing.
 */
export async function subscribe(userId: string, b: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<void> {
  const p256dhOk = b64urlLen(b.keys.p256dh, 65) && Buffer.from(b.keys.p256dh, 'base64url')[0] === 0x04;
  if (!isAllowedEndpoint(b.endpoint) || !p256dhOk || !b64urlLen(b.keys.auth, 16)) {
    throw new HttpError('bad_request', 400, 'invalid push subscription');
  }
  const keys = JSON.stringify({ p256dh: b.keys.p256dh, auth: b.keys.auth });
  await tx(async (c) => {
    // Serialize this user's subscribes so the cap can't be raced past.
    await query('select 1 from users where id = $1 for no key update', [userId], c);
    const [existing] = await query<{ user_id: string }>('select user_id from push_subscriptions where endpoint = $1', [b.endpoint], c);
    if (existing) {
      if (existing.user_id === userId) await query('update push_subscriptions set keys = $2 where endpoint = $1', [b.endpoint, keys], c);
      return;
    }
    const [{ n } = { n: 0 }] = await query<{ n: number }>('select count(*)::int as n from push_subscriptions where user_id = $1', [userId], c);
    if (n >= MAX_SUBS) throw new HttpError('conflict', 409, `at most ${MAX_SUBS} push subscriptions`);
    await query('insert into push_subscriptions (user_id, endpoint, keys) values ($1, $2, $3) on conflict (endpoint) do nothing', [userId, b.endpoint, keys], c);
  });
}

/** Removes one of the caller's subscriptions; silent if it isn't theirs. */
export async function unsubscribe(userId: string, endpoint: string): Promise<void> {
  await query('delete from push_subscriptions where endpoint = $1 and user_id = $2', [endpoint, userId]);
}

/** VAPID public key (platform writes `app_settings.push.vapidPublicKey`), or null until set up or while an admin has push off (v0.18). */
export async function vapidPublicKey(): Promise<string | null> {
  const [r] = await query<{ k: string | null }>(
    `select value->>'vapidPublicKey' as k from app_settings where key = 'push' and coalesce(value->>'disabled', 'false') <> 'true'`,
  );
  return r?.k ?? null;
}

const inDays = (d: number) => (d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);

const cap = (s: string) => (s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX - 1)}…` : s);

/** Plain push text per kind. Payloads never carry grab info for owners (A7); emails never leave. */
export function pushText(n: KindPayload): string {
  switch (n.kind) {
    case 'price_drop':
      return cap(`Price drop: ${n.payload.title}`);
    case 'item_removed':
      return cap(`An item you planned to give was removed: ${n.payload.title}`);
    case 'item_unshared':
      return cap(`An item you planned to give is no longer shared with you: ${n.payload.title}`);
    case 'reveal_requested':
      return cap(`Someone asked who is giving "${n.payload.title}"`);
    case 'reveal_answered':
      return cap(`A gift-giver revealed themselves for "${n.payload.title}"`);
    case 'occasion_past':
      return cap(`${n.payload.name} has passed. Re-list any items?`);
    case 'member_joined':
      return cap(`${n.payload.member.displayName} joined ${n.payload.groupName}`);
    case 'approval_needed':
      return 'A new account is waiting for approval';
    case 'invite_minted':
      return cap(`${n.payload.mintedBy.displayName} created an account invite`);
    case 'group_invited':
      return cap(`${n.payload.invitedBy.displayName} invited you to ${n.payload.groupName}`);
    case 'occasion_soon':
      return cap(`${n.payload.name} is ${inDays(n.payload.days)}. Is your wishlist up to date?`);
    case 'item_added':
      return cap(`${n.payload.owner.displayName} added a gift in ${n.payload.groupName}: ${n.payload.title}`);
    case 'gift_reminder':
      return cap(`${n.payload.owner.displayName}'s ${n.payload.name} is ${inDays(n.payload.days)}: ${n.payload.available} gift${n.payload.available === 1 ? '' : 's'} still open`);
  }
}

/**
 * Delivers one notification to each of its user's subscriptions through `safeFetch` (one outbound path):
 * VAPID auth goes only to N1 push hosts, `redirect:'error'`, 10 s. 404/410 deletes the subscription; other failures are dropped (push is best-effort).
 * No VAPID key configured → nothing is sent.
 */
export async function sendPush(notificationId: string, signal: AbortSignal): Promise<void> {
  const [n] = await query<KindPayload & { user_id: string }>(
    'select user_id, kind, payload from notifications where id = $1',
    [notificationId],
  );
  if (!n) return;
  const subs = await query<{ id: string; endpoint: string; keys: { p256dh: string; auth: string } }>(
    'select id, endpoint, keys from push_subscriptions where user_id = $1',
    [n.user_id],
  );
  if (!subs.length) return;
  const publicKey = await vapidPublicKey();
  const privateKey = publicKey ? await getSecret('vapid_private_key') : null;
  if (!publicKey || !privateKey) return;
  const payload = JSON.stringify({ kind: n.kind, body: pushText(n) });
  for (const s of subs) {
    if (!isAllowedEndpoint(s.endpoint)) continue;
    const d = generateRequestDetails({ endpoint: s.endpoint, keys: s.keys }, payload, {
      vapidDetails: { subject: process.env.APP_ORIGIN!, publicKey, privateKey },
      TTL: 24 * 3600,
    });
    // ponytail: sequential sends; fan out if users ever have many subscriptions.
    // The HTTP client sets Content-Length itself; everything else as strings.
    const headers = Object.fromEntries(
      Object.entries(d.headers as Record<string, string | number>).filter(([k]) => k.toLowerCase() !== 'content-length').map(([k, v]) => [k, String(v)]),
    );
    const res = await safeFetch(d.endpoint, {
      method: 'POST',
      headers,
      body: d.body as Uint8Array,
      redirect: 'error',
      timeoutMs: 10_000,
      maxBytes: 4096,
      signal,
    }).catch(() => null);
    if (res && (res.status === 404 || res.status === 410)) await query('delete from push_subscriptions where id = $1', [s.id]);
  }
}
