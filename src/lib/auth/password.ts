import 'server-only';
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { HttpError } from '@/lib/http/errors';
import { COMMON_PASSWORDS } from './commonPasswords';

// H3: scrypt N=2^17, r=8, p=1, maxmem 256 MiB, 16-byte salt.
const PROD_LOG_N = 17;
const R = 8;
const P = 1;
const MAXMEM = 256 * 1024 * 1024;
const KEYLEN = 32;
let logN = PROD_LOG_N;

// Process-wide hash semaphore (H3): ≤2 running, ≤16 queued, else 503 at once.
const MAX_ACTIVE = 2;
const MAX_QUEUE = 16;
let active = 0;
const waiting: (() => void)[] = [];

/** Shortest and longest password accepted (H3; the cap bounds hashing input). */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

/** Test-only: cheaper scrypt so suites stay fast. One test asserts the production params. */
export function __setScryptCostForTests(log2N: number = PROD_LOG_N): void {
  logN = log2N;
  decoy = null;
}

const derive = (pw: string, salt: Buffer, o: ScryptOptions): Promise<Buffer> =>
  new Promise((res, rej) => scrypt(pw.normalize('NFC'), salt, KEYLEN, o, (e, k) => (e ? rej(e) : res(k))));

/** Runs `fn` in a semaphore slot; throws 503 `busy` when the queue is full. */
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_ACTIVE) {
    if (waiting.length >= MAX_QUEUE) throw new HttpError('busy', 503, 'server busy, try again shortly', { 'Retry-After': '2' });
    await new Promise<void>((r) => waiting.push(r));
  } else active++;
  try {
    return await fn();
  } finally {
    // Hand the slot straight to the next waiter, or free it.
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/**
 * Hashes a password (H3) as `scrypt$1$<log2N>$<r>$<p>$<salt>$<hash>` (base64url).
 * @throws HttpError 503 `busy` when the hash semaphore is saturated.
 */
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const n = logN;
  const key = await slot(() => derive(pw, salt, { N: 2 ** n, r: R, p: P, maxmem: MAXMEM }));
  return `scrypt$1$${n}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/**
 * Constant-time check of `pw` against a stored hash; malformed hashes are a non-match.
 * @throws HttpError 503 `busy` when the hash semaphore is saturated.
 */
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const m = /^scrypt\$1\$(\d{1,2})\$(\d{1,2})\$(\d{1,2})\$([\w-]{22})\$([\w-]{43})$/.exec(stored);
  if (!m) return false;
  const [n, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (n < 1 || n > 20 || r < 1 || r > 16 || p < 1 || p > 4) return false;
  const want = Buffer.from(m[5]!, 'base64url');
  const got = await slot(() => derive(pw, Buffer.from(m[4]!, 'base64url'), { N: 2 ** n, r, p, maxmem: MAXMEM }));
  return timingSafeEqual(got, want);
}

let decoy: Promise<string> | null = null;

/**
 * Spends one full verify against a decoy hash (unknown/inactive accounts) so timing matches a real
 * login; always false (H3).
 */
export async function verifyDecoy(pw: string): Promise<false> {
  const d = (decoy ??= hashPassword(randomBytes(32).toString('base64url')).catch((e) => {
    decoy = null;
    throw e;
  }));
  await verifyPassword(pw, await d);
  return false;
}

/**
 * Password policy (H3): 12..256 chars, not a common password, not one repeated character.
 * @returns A user-safe reason, or null if acceptable.
 */
export function passwordProblem(pw: string): string | null {
  if (pw.length < PASSWORD_MIN) return `password must be at least ${PASSWORD_MIN} characters`;
  if (pw.length > PASSWORD_MAX) return `password must be at most ${PASSWORD_MAX} characters`;
  const lower = pw.toLowerCase();
  if (new Set(lower).size < 4 || COMMON_PASSWORDS.has(lower)) return 'password is too common';
  return null;
}
