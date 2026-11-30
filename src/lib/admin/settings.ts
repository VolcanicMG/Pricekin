import 'server-only';
import { audit } from '@/lib/audit/audit';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';

/** Registration modes (Access model). */
export const REGISTRATION_MODES = ['invite_only', 'approval'] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];
/** Two-factor requirement (v0.13): whose accounts must enroll TOTP before doing anything else. */
export const TOTP_POLICIES = ['off', 'admins', 'everyone'] as const;
export type TotpPolicy = (typeof TOTP_POLICIES)[number];

/** True when `policy` requires TOTP for `role`. Unknown values read as 'off'. */
export const totpPolicyCovers = (policy: unknown, role: 'admin' | 'member'): boolean =>
  policy === 'everyone' || (policy === 'admins' && role === 'admin');

/** `app_settings.totp_policy`, defaulting to 'off'. */
export async function getTotpPolicy(db?: Db): Promise<TotpPolicy> {
  const [r] = await query<{ value: unknown }>("select value from app_settings where key = 'totp_policy'", [], db);
  return TOTP_POLICIES.includes(r?.value as TotpPolicy) ? (r!.value as TotpPolicy) : 'off';
}
const MAX_RETAILERS = 50;
// Lowercase DNS hostname with ≥2 labels and an alphabetic TLD: no scheme, port, path or IP literal.
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * `trusted_retailers` entry (v0.11): lowercase hostname minus ONE leading `www.`, `m.` or `smile.`,
 * the same key as catalog's `retailerOf`, so entries match listings.retailer.
 * @throws HttpError 400 for anything that isn't a plain hostname.
 */
export function normalizeRetailer(raw: string): string {
  const h = raw.trim().toLowerCase().replace(/\.$/, '').replace(/^(?:www|m|smile)\./, '');
  if (!HOST.test(h)) throw new HttpError('bad_request', 400, 'trustedRetailers: expected hostnames like shop.example.com');
  return h;
}

/** Admin-editable settings (GET/PATCH /api/admin/settings). */
export type AdminSettings = { registrationMode: RegistrationMode; trustedRetailers: string[]; totpPolicy: TotpPolicy };

/** Upserts one `app_settings` row inside the caller's transaction. */
export async function putSetting(key: string, value: unknown, actorId: string, db: Db): Promise<void> {
  await query(
    `insert into app_settings (key, value, updated_by, updated_at) values ($1, $2, $3, now())
     on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), actorId],
    db,
  );
}

/** GET /api/admin/settings. */
export async function getSettings(): Promise<AdminSettings> {
  const rows = await query<{ key: string; value: unknown }>("select key, value from app_settings where key in ('registration_mode', 'trusted_retailers', 'totp_policy')");
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const mode = REGISTRATION_MODES.includes(v.registration_mode as RegistrationMode) ? (v.registration_mode as RegistrationMode) : 'invite_only';
  const list = Array.isArray(v.trusted_retailers) ? v.trusted_retailers.filter((x): x is string => typeof x === 'string') : [];
  const totpPolicy = TOTP_POLICIES.includes(v.totp_policy as TotpPolicy) ? (v.totp_policy as TotpPolicy) : 'off';
  return { registrationMode: mode, trustedRetailers: list, totpPolicy };
}

/**
 * PATCH /api/admin/settings (step-up on the route): validated, deduped, audited in one transaction.
 * A TOTP policy other than 'off' covers every admin, so the acting admin must be enrolled first (409).
 */
export async function patchSettings(actorId: string, ipPrefix: string, p: Partial<AdminSettings>): Promise<AdminSettings> {
  const retailers = p.trustedRetailers && [...new Set(p.trustedRetailers.map(normalizeRetailer))];
  if (retailers && retailers.length > MAX_RETAILERS) throw new HttpError('bad_request', 400, `trustedRetailers: at most ${MAX_RETAILERS}`);
  await tx(async (c) => {
    if (p.totpPolicy && p.totpPolicy !== 'off') {
      // Row lock serialises with disableTotp's, so the actor can't drop TOTP mid-change.
      const [me] = await query<{ totp_enabled: boolean }>('select totp_enabled from users where id = $1 for update', [actorId], c);
      if (!me?.totp_enabled) throw new HttpError('conflict', 409, 'Turn on two-factor for your own account before requiring it.');
    }
    if (p.totpPolicy) await putSetting('totp_policy', p.totpPolicy, actorId, c);
    if (p.registrationMode) await putSetting('registration_mode', p.registrationMode, actorId, c);
    if (retailers) await putSetting('trusted_retailers', retailers, actorId, c);
    // `twoFactor`, not `totpPolicy`: audit() scrubs keys that look like credentials.
    const meta = { registrationMode: p.registrationMode ?? null, trustedRetailers: retailers ?? null, twoFactor: p.totpPolicy ?? null };
    await audit({ action: 'settings.update', actorId, ipPrefix, meta }, c);
  });
  return getSettings();
}
