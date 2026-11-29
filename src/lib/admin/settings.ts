import 'server-only';
import { audit } from '@/lib/audit/audit';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';

/** Registration modes (Access model). */
export const REGISTRATION_MODES = ['invite_only', 'approval'] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];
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
export type AdminSettings = { registrationMode: RegistrationMode; trustedRetailers: string[] };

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
  const rows = await query<{ key: string; value: unknown }>("select key, value from app_settings where key in ('registration_mode', 'trusted_retailers')");
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const mode = REGISTRATION_MODES.includes(v.registration_mode as RegistrationMode) ? (v.registration_mode as RegistrationMode) : 'invite_only';
  const list = Array.isArray(v.trusted_retailers) ? v.trusted_retailers.filter((x): x is string => typeof x === 'string') : [];
  return { registrationMode: mode, trustedRetailers: list };
}

/** PATCH /api/admin/settings (step-up on the route): validated, deduped, audited in one transaction. */
export async function patchSettings(actorId: string, ipPrefix: string, p: Partial<AdminSettings>): Promise<AdminSettings> {
  const retailers = p.trustedRetailers && [...new Set(p.trustedRetailers.map(normalizeRetailer))];
  if (retailers && retailers.length > MAX_RETAILERS) throw new HttpError('bad_request', 400, `trustedRetailers: at most ${MAX_RETAILERS}`);
  await tx(async (c) => {
    if (p.registrationMode) await putSetting('registration_mode', p.registrationMode, actorId, c);
    if (retailers) await putSetting('trusted_retailers', retailers, actorId, c);
    await audit(
      { action: 'settings.update', actorId, ipPrefix, meta: { registrationMode: p.registrationMode ?? null, trustedRetailers: retailers ?? null } },
      c,
    );
  });
  return getSettings();
}
