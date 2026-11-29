import 'server-only';
import { query } from '@/lib/db';
import type { Audit } from '@/lib/types';

// Defensive C4 redaction: keys that could ever carry a credential.
const SECRETISH = /pass|secret|token|key|cookie|totp|otp|code|envelope|auth|credential|session/i;

/** Copy of `meta` with secret-looking keys dropped and long strings cut (depth-capped). */
function scrub(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.length > 200 ? `${v.slice(0, 200)}…` : v;
  if (v === null || typeof v !== 'object') return typeof v === 'number' || typeof v === 'boolean' ? v : null;
  if (depth >= 3) return null;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => scrub(x, depth + 1));
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>)
      .filter(([k]) => !SECRETISH.test(k))
      .map(([k, x]) => [k, scrub(x, depth + 1)]),
  );
}

/**
 * Appends one audit_log row (H11) and mirrors it to stdout as a JSON line. Throws if the insert
 * fails, so an unauditable security action fails rather than going unrecorded.
 * @param db Pass the transaction client so the row commits with the change it records (P3-2).
 */
export const audit: Audit = async (e, db) => {
  const meta = scrub(e.meta ?? {}) as Record<string, unknown>;
  const [row] = await query<{ id: string; at: Date }>(
    'insert into audit_log (actor_id, ip_prefix, action, target, meta) values ($1, $2, $3, $4, $5) returning id, at',
    [e.actorId, e.ipPrefix ?? null, e.action, e.target ?? null, meta],
    db,
  );
  console.log(
    JSON.stringify({ audit: { id: row!.id, at: row!.at.toISOString(), action: e.action, actorId: e.actorId, ipPrefix: e.ipPrefix ?? null, target: e.target ?? null, meta } }),
  );
};
