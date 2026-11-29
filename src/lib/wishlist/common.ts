import { HttpError } from '@/lib/http/errors';
import { body, type Validator } from '@/lib/http/validate';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** H9: every authz/existence failure on items/groups/occasions/reveals is a 404. */
export const notFound = (): HttpError => new HttpError('not_found');

/**
 * A route `:id` param. A malformed id is just another thing that doesn't exist (404, never 400),
 * and it never reaches Postgres as an invalid uuid.
 */
export function idParam(v: string | undefined): string {
  if (!v || !UUID_RE.test(v)) throw notFound();
  return v.toLowerCase();
}

/** Body/payload uuid field (400 on bad input). */
export const uuid = (): Validator<string> => (v, path = '') => {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new HttpError('bad_request', 400, `${path || 'value'}: expected uuid`);
  return v.toLowerCase();
};

/** `YYYY-MM-DD` that is a real calendar date. */
export const isoDate = (): Validator<string> => (v, path = '') => {
  const ok = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
  if (!ok) throw new HttpError('bad_request', 400, `${path || 'value'}: expected YYYY-MM-DD`);
  return v as string;
};

/** ISO string or null for DTO timestamps. */
export const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Postgres unique-violation check (e.g. the solo-grab race). */
export const isUniqueViolation = (err: unknown, constraint?: string): boolean =>
  (err as { code?: string })?.code === '23505' && (!constraint || (err as { constraint?: string }).constraint === constraint);

/** Postgres FK-violation check. */
export const isFkViolation = (err: unknown): boolean => (err as { code?: string })?.code === '23503';

/** A 201 JSON response for creates. */
export const created = (data: unknown): Response => Response.json(data, { status: 201 });

/** Like `body()`, but an empty request body counts as `{}`. */
export async function optionalBody<T>(req: Request, v: Validator<T>): Promise<T> {
  const text = await req.text();
  if (!text.trim()) return v({});
  return body(new Request(req.url, { method: 'POST', body: text }), v);
}
