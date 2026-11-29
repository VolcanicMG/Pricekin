import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createSession } from '@/lib/auth/session';
import { query } from '@/lib/db';

export const ROOT = join(import.meta.dirname, '..', '..');
export const APP_DIR = join(ROOT, 'src', 'app');
export const API_DIR = join(APP_DIR, 'api');
export const ORIGIN = process.env.APP_ORIGIN ?? 'https://pricekin.test';
export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
export type Method = (typeof METHODS)[number];

/** Every file under `dir`, recursively, as absolute paths. */
export function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name));
}

/** All `route.ts`/`route.tsx` files under `src/app/api`. */
export const apiRouteFiles = (): string[] => walk(API_DIR).filter((f) => /[/\\]route\.tsx?$/.test(f));

/** Methods a route file exports (static read; `export const X =` or `export async function X`). */
export function exportedMethods(file: string): Method[] {
  const src = readFileSync(file, 'utf8');
  return METHODS.filter((m) => new RegExp(`export\\s+(const|let|var|async\\s+function|function)\\s+${m}\\b`).test(src));
}

/** URL path pattern of a route file, e.g. `/api/items/[id]/grab`. */
export const patternOf = (file: string): string =>
  '/' + relative(APP_DIR, file).split(sep).slice(0, -1).filter((s) => !/^\(.*\)$/.test(s)).join('/');

/** Turns a pattern into a concrete path, filling every dynamic segment with `fill`. */
export const concrete = (pattern: string, fill = '00000000-0000-4000-8000-000000000000'): string =>
  pattern.replace(/\[\.{0,3}[^\]]+\]/g, fill);

type Match = { file: string; params: Record<string, string> };

/** Resolves a concrete API path (no query) to its route file; static segments beat dynamic ones. */
export function resolve(path: string): Match | null {
  const want = path.split('?')[0]!.split('/').filter(Boolean);
  let best: (Match & { score: number }) | null = null;
  for (const file of apiRouteFiles()) {
    const segs = patternOf(file).split('/').filter(Boolean);
    const params: Record<string, string> = {};
    let score = 0;
    let ok = true;
    let rest = false;
    for (let i = 0; i < segs.length && ok; i++) {
      const s = segs[i]!;
      const catchAll = /^\[\.\.\.(.+)\]$/.exec(s);
      const dyn = /^\[(.+)\]$/.exec(s);
      if (catchAll) {
        params[catchAll[1]!] = want.slice(i).join('/');
        ok = want.length > i;
        rest = true;
      } else if (dyn && want[i] !== undefined) params[dyn[1]!] = want[i]!;
      else if (want[i] === s) score++;
      else ok = false;
    }
    if (ok && (rest || segs.length === want.length) && (!best || score > best.score)) best = { file, params, score };
  }
  return best && { file: best.file, params: best.params };
}

/** True when a handler for `method path` exists on disk (use with `it.skipIf(!has(...))`). */
export function has(method: Method, path: string): boolean {
  const m = resolve(path);
  return !!m && exportedMethods(m.file).includes(method);
}

/**
 * Q19-5 zero-skip gate: with `REQUIRE_ALL_SUITES=1` (integration CI) no invariant may skip, so a missing
 * or renamed route/module fails loudly instead of silently dropping a security test.
 */
export const REQUIRE_ALL = process.env.REQUIRE_ALL_SUITES === '1';
/** Wrap every `skipIf` condition in this: it is always false under `REQUIRE_ALL_SUITES=1`. */
export const absent = (cond: boolean): boolean => !REQUIRE_ALL && cond;

/** Skip reason helper: `it.skipIf(missing('GET /api/x'))`. Every route in the list must exist (see `absent`). */
export const missing = (...specs: string[]): boolean =>
  absent(
    specs.some((s) => {
      const [m, p] = s.split(' ') as [Method, string];
      return !has(m, p);
    }),
  );

export type Actor = { id: string; cookie: string; ip: string; email: string; displayName: string };
export type CallOpts = { as?: Actor | null; body?: unknown; headers?: Record<string, string>; ip?: string; csrf?: boolean };
/** Parsed body of an endpoint whose DTO may not exist yet; suites assert its shape at runtime. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;
export type Res = { status: number; headers: Headers; text: string; json: Json; ms: number };

/**
 * Calls a route handler in-process the way Next would (params as a Promise). Mutations carry a
 * valid Origin + `x-pricekin` unless `csrf: false`. Throws if the route doesn't exist.
 */
export async function api(method: Method, path: string, o: CallOpts = {}): Promise<Res> {
  const m = resolve(path);
  if (!m) throw new Error(`no route file for ${path}`);
  const mod = (await import(m.file)) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
  const fn = mod[method];
  if (!fn) throw new Error(`${m.file} exports no ${method}`);
  const headers: Record<string, string> = { 'x-real-ip': o.ip ?? o.as?.ip ?? '198.51.100.1' };
  if (o.csrf !== false && !['GET', 'HEAD', 'OPTIONS'].includes(method)) Object.assign(headers, { origin: ORIGIN, 'x-pricekin': '1' });
  if (o.as) headers.cookie = o.as.cookie;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  Object.assign(headers, o.headers);
  const req = new Request(new URL(path, ORIGIN), {
    method,
    headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const t0 = performance.now();
  const res = await fn(req, { params: Promise.resolve(m.params) });
  const text = await res.text();
  const ms = performance.now() - t0;
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON (images) */
  }
  return { status: res.status, headers: res.headers, text, json, ms };
}

// ───────────── DB fixtures (schema per db/migrations/001_init.sql) ─────────────

let n = 0;
const uniq = () => `${process.pid}-${Date.now().toString(36)}-${++n}`;
/** A fresh documentation-range IPv4 per actor so rate buckets never collide across tests. */
export const freshIp = (): string => `203.0.${(n >> 8) & 255}.${n++ & 255}`;

/** Inserts an active user (password hash is a placeholder; can't log in) and a session cookie. */
export async function user(
  o: { role?: 'admin' | 'member'; totp?: boolean; stepUp?: boolean; name?: string; status?: string } = {},
): Promise<Actor> {
  const email = `qa-${uniq()}@test.invalid`;
  const displayName = o.name ?? `QA ${n}`;
  const [u] = await query<{ id: string }>(
    `insert into users (email, display_name, password_hash, status, role, totp_enabled)
     values ($1, $2, 'x', $3, $4, $5) returning id`,
    [email, displayName, o.status ?? 'active', o.role ?? 'member', o.totp ?? o.role === 'admin'],
  );
  const { tokenHash, token } = await createSession(u!.id);
  if (o.stepUp) await query('update sessions set step_up_at = now() where token_hash = $1', [tokenHash]);
  return { id: u!.id, cookie: `__Host-pk_session=${token}`, ip: freshIp(), email, displayName };
}

/** A group with `admin` as group admin and the rest as members. */
export async function group(admin: Actor, members: Actor[] = []): Promise<string> {
  const [g] = await query<{ id: string }>(`insert into groups (name, created_by) values ($1, $2) returning id`, [`G ${uniq()}`, admin.id]);
  await query(`insert into group_members (group_id, user_id, role) values ($1, $2, 'admin')`, [g!.id, admin.id]);
  for (const m of members) await query(`insert into group_members (group_id, user_id) values ($1, $2)`, [g!.id, m.id]);
  return g!.id;
}

/** An item owned by `owner`, shared to `groups` (zero groups = private draft). */
export async function item(owner: Actor, o: { mode?: 'solo' | 'group'; groups?: string[]; title?: string; targetCents?: number } = {}): Promise<string> {
  const [i] = await query<{ id: string }>(
    `insert into items (owner_id, title, mode, target_cents) values ($1, $2, $3, $4) returning id`,
    [owner.id, o.title ?? `Item ${uniq()}`, o.mode ?? 'solo', o.targetCents ?? null],
  );
  for (const g of o.groups ?? []) await query(`insert into item_groups (item_id, group_id) values ($1, $2)`, [i!.id, g]);
  return i!.id;
}

/**
 * Grabs `itemId` as `who`: through the API when POST /api/items/:id/grab exists (real side effects),
 * else a direct row so owner-side suites can run before wishlist lands.
 */
export async function grab(itemId: string, who: Actor, o: { state?: 'reserved' | 'bought'; amountCents?: number; note?: string } = {}): Promise<void> {
  const path = `/api/items/${itemId}/grab`;
  if (has('POST', path)) {
    const body: Record<string, unknown> = {};
    if (o.amountCents !== undefined) body.amountCents = o.amountCents;
    if (o.note !== undefined) body.note = o.note;
    const r = await api('POST', path, { as: who, body });
    if (r.status >= 300) throw new Error(`grab failed ${r.status} ${r.text}`);
    if (o.state === 'bought') {
      const p = await api('PATCH', path, { as: who, body: { state: 'bought' } });
      if (p.status >= 300) throw new Error(`grab PATCH failed ${p.status} ${p.text}`);
    }
    return;
  }
  await query(
    `insert into grabs (item_id, mode, user_id, state, amount_cents, note)
     select id, mode, $2, $3, $4, $5 from items where id = $1`,
    [itemId, who.id, o.state ?? 'reserved', o.amountCents ?? null, o.note ?? ''],
  );
}

/**
 * A product with one listing and one price point; returns ids. The listing is 31 days old unless
 * `fresh`, so the v0.8 A7 predicate (creator, tracker, or older than 30 d) shows it to everyone.
 */
export async function product(o: { title?: string; cents?: number; affiliate?: boolean; createdBy?: Actor; imageId?: string; fresh?: boolean } = {}) {
  const [p] = await query<{ id: string }>(`insert into products (title, brand, category, image_id) values ($1, 'QA', 'audio', $2) returning id`, [
    o.title ?? `QA Widget ${uniq()}`,
    o.imageId ?? null,
  ]);
  const [l] = await query<{ id: string }>(
    `insert into listings (product_id, retailer, url, had_affiliate_tag, created_by, last_checked_at, created_at)
     values ($1, 'shop.example.com', $2, $3, $4, now(), now() - ($5 || ' days')::interval) returning id`,
    [p!.id, `https://shop.example.com/p/${uniq()}`, o.affiliate ?? false, o.createdBy?.id ?? null, o.fresh ? '0' : '31'],
  );
  await query(`insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, now(), $2, true)`, [l!.id, o.cents ?? 4999]);
  return { productId: p!.id, listingId: l!.id };
}

/** Every key anywhere in a JSON value (deep). */
export function deepKeys(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => deepKeys(x, out));
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      deepKeys(x, out);
    }
  return out;
}

/** Every string anywhere in a JSON value (deep), with its key. */
export function deepStrings(v: unknown, key = '', out: [string, string][] = []): [string, string][] {
  if (typeof v === 'string') out.push([key, v]);
  else if (Array.isArray(v)) v.forEach((x) => deepStrings(x, key, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) deepStrings(x, k, out);
  return out;
}

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
