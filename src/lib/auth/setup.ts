import 'server-only';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { audit } from '@/lib/audit/audit';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { hashPassword } from './password';
import { createSession } from './session';

/** Where the setup token file lives (`/run/pricekin`; `PRICEKIN_RUN_DIR` overrides for dev/tests). */
export const runDir = (): string => process.env.PRICEKIN_RUN_DIR || '/run/pricekin';
const tokenFile = (dir: string) => path.join(dir, 'setup-token');

/** True while `users` is empty (first run). */
export async function needsSetup(db?: Db): Promise<boolean> {
  const [r] = await query<{ empty: boolean }>('select not exists (select 1 from users) as empty', [], db);
  return r!.empty;
}

/**
 * Boot hook (Access model "First run"): while `users` is empty, mints a fresh 32-byte token, logs it and
 * writes `<dir>/setup-token` (0600). The file is the source of truth for `/api/setup`. Once users exist,
 * removes any stale file.
 * @returns The token, or null when setup is done.
 */
export async function ensureSetupToken(dir: string = runDir()): Promise<string | null> {
  const file = tokenFile(dir);
  if (!(await needsSetup())) {
    await rm(file, { force: true });
    return null;
  }
  const token = randomBytes(32).toString('base64url');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await rm(tmp, { force: true });
  await writeFile(tmp, `${token}\n`, { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
  console.log(`[pricekin] first-run setup token: ${token} (also in ${file}). Open /setup to create the admin.`);
  return token;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * POST /api/setup: creates the first admin. Constant-time token check against the file, then one
 * transaction under `pg_advisory_xact_lock` that re-checks `users` is empty. The token file is
 * deleted on success. 404 once setup is done or when no token file exists.
 * @returns The new admin's full session Set-Cookie value (TOTP is optional unless the v0.13 policy says otherwise).
 */
export async function completeSetup(
  b: { token: string; email: string; displayName: string; password: string },
  ctx: { ipPrefix: string; ua: string | null },
  dir: string = runDir(),
): Promise<{ cookie: string; userId: string }> {
  const file = tokenFile(dir);
  const expected = (await readFile(file, 'utf8').catch(() => '')).trim();
  if (!expected || !(await needsSetup())) throw new HttpError('not_found');
  if (!timingSafeEqual(digest(b.token), digest(expected))) throw new HttpError('unauthenticated', 401, 'invalid setup token');
  const hash = await hashPassword(b.password);
  const out = await tx(async (c) => {
    await query("select pg_advisory_xact_lock(hashtext('pricekin:setup'))", [], c);
    if (!(await needsSetup(c))) throw new HttpError('not_found');
    const [u] = await query<{ id: string }>(
      // v0.27: the first admin is the owner (never demoted, suspended or deleted)
      `insert into users (email, display_name, password_hash, role, status, owner) values ($1, $2, $3, 'admin', 'active', true) returning id`,
      [b.email, b.displayName, hash],
      c,
    );
    const s = await createSession(u!.id, { ipPrefix: ctx.ipPrefix, ua: ctx.ua }, c);
    await audit({ action: 'setup.complete', actorId: u!.id, ipPrefix: ctx.ipPrefix, target: u!.id }, c);
    return { cookie: s.cookie, userId: u!.id };
  });
  await rm(file, { force: true });
  return out;
}
