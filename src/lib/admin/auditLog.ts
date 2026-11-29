import 'server-only';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { AuditRow } from '@/lib/types';

/** One page of the audit log plus the cursor for the next (older) page. */
export type AuditPage = { rows: AuditRow[]; nextCursor: string | null };

const bad = () => new HttpError('bad_request', 400, 'invalid cursor');

const BIGINT_MAX = 9223372036854775807n;

/** Decodes a `nextCursor` (base64url of `<epoch µs>|<id>`; µs keeps full `timestamptz` precision, N2). */
function decodeCursor(c: string): { us: string; id: string } {
  const [us, id] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  if (!/^\d{1,19}$/.test(us ?? '') || !/^\d{1,19}$/.test(id ?? '') || BigInt(us!) > BIGINT_MAX || BigInt(id!) > BIGINT_MAX) throw bad();
  return { us: us!, id: id! };
}

/**
 * GET /api/admin/audit: newest first, keyset-paginated on (at, id).
 * @param o.before Cursor from the previous page.
 * @param o.limit 1..200 (default 50).
 */
export async function listAudit(o: { before?: string; limit?: number }): Promise<AuditPage> {
  const limit = o.limit ?? 50;
  const cur = o.before ? decodeCursor(o.before) : null;
  const rows = await query<{ id: string; at: Date; us: string; actor_id: string | null; actor_name: string | null; ip_prefix: string | null; action: string; target: string | null; meta: Record<string, unknown> }>(
    `select a.id, a.at, (extract(epoch from a.at) * 1000000)::bigint::text as us, a.actor_id, u.display_name as actor_name, a.ip_prefix, a.action, a.target, a.meta
       from audit_log a left join users u on u.id = a.actor_id
      where $1::bigint is null or (a.at, a.id) < (timestamptz 'epoch' + $1::bigint * interval '1 microsecond', $2::bigint)
      order by a.at desc, a.id desc limit $3`,
    [cur?.us ?? null, cur?.id ?? null, limit + 1],
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page.map((r) => ({
      id: r.id, at: r.at.toISOString(), actor: r.actor_id ? { id: r.actor_id, displayName: r.actor_name ?? '' } : null,
      ipPrefix: r.ip_prefix, action: r.action, target: r.target, meta: r.meta,
    })),
    nextCursor: rows.length > limit && last ? Buffer.from(`${last.us}|${last.id}`).toString('base64url') : null,
  };
}
