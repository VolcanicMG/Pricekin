import 'server-only';
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { audit } from '@/lib/audit/audit';
import type { PoolClient } from 'pg';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import type { AiConfig, SecretName, SecretStatus } from '@/lib/types';

// C1 envelope: 0x01 | keyId | iv(12) | tag(16) | ct
const VERSION = 0x01;
const IV = 12;
const TAG = 16;
const HEAD = 2 + IV + TAG;
const MAX_SECRET = 8192;

// C6 env fallbacks; the keys double as the list of live secret names (Best Buy/eBay dropped, v0.8 removes them from SecretName).
const ENV_FALLBACK: Partial<Record<SecretName, string | null>> = {
  ai_key: 'AI_API_KEY',
  vapid_private_key: null,
  brave_key: null,
};
const NAMES = Object.keys(ENV_FALLBACK) as SecretName[];

type Key = { id: number; aes: Buffer; mac: Buffer };
let ring: Key[] | null = null;

/** Strict base64 → exactly 32 bytes; the message never includes key material. */
function decodeKey(raw: string, label: string): Buffer {
  const s = raw.trim();
  const buf = /^[A-Za-z0-9+/]+={0,2}$/.test(s) ? Buffer.from(s, 'base64') : Buffer.alloc(0);
  if (buf.length !== 32) throw new Error(`${label} must be 32 bytes, base64-encoded (e.g. \`openssl rand -base64 32\`)`);
  return buf;
}

/** HKDF-SHA256 subkeys (C2): the raw APP_KEY is never used directly. */
function derive(raw: Buffer): Key {
  const sub = (info: string) => Buffer.from(hkdfSync('sha256', raw, Buffer.alloc(0), info, 32));
  const aes = sub('pricekin/secrets/v1');
  return { id: createHash('sha256').update(aes).digest()[0]!, aes, mac: sub('pricekin/hmac/v1') };
}

/** Primary first, then the APP_KEY_OLD decrypt-only ring. Built once, cached. */
function keyring(): Key[] {
  if (ring) return ring;
  const file = process.env.APP_KEY_FILE?.trim();
  let primary: string | undefined;
  if (file) {
    try {
      primary = readFileSync(file, 'utf8');
    } catch {
      throw new Error('APP_KEY_FILE is set but unreadable');
    }
  } else primary = process.env.APP_KEY;
  if (!primary?.trim()) throw new Error('APP_KEY (or APP_KEY_FILE) is required; refusing to start');
  const keys = [derive(decodeKey(primary, file ? 'APP_KEY_FILE' : 'APP_KEY'))];
  const old = process.env.APP_KEY_OLD ?? '';
  if (old.trim()) {
    old.split(',').forEach((entry, i) => keys.push(derive(decodeKey(entry, `APP_KEY_OLD entry ${i + 1}`))));
  }
  return (ring = keys);
}

/**
 * Validates APP_KEY / APP_KEY_FILE and every APP_KEY_OLD entry (C2). The boot hook calls it so a
 * missing, short or malformed key stops the process instead of failing mid-request.
 * @throws Error describing which variable is wrong (never its value).
 */
export function assertAppKey(): void {
  ring = null;
  keyring();
}

/** Test-only: forget the cached keyring after mutating APP_KEY* env. */
export function __resetKeyringForTests(): void {
  ring = null;
}

/**
 * Seals a UTF-8 string under the primary key (C1), binding it to `aad`.
 * @param plaintext Value to encrypt.
 * @param aad Context the envelope is bound to, e.g. the secret name or `totp|<userId>`.
 * @returns The v1 envelope.
 */
export function seal(plaintext: string, aad: string): Buffer {
  const { id, aes } = keyring()[0]!;
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', aes, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from([VERSION, id]), iv, c.getAuthTag(), ct]);
}

/** Opens with the ring keys whose id matches (more than one only on a keyId collision). */
function tryOpen(envelope: Buffer, aad: string, keys: Key[]): string | null {
  if (envelope.length < HEAD || envelope[0] !== VERSION) return null;
  const iv = envelope.subarray(2, 2 + IV);
  const tag = envelope.subarray(2 + IV, HEAD);
  const ct = envelope.subarray(HEAD);
  for (const k of keys) {
    if (k.id !== envelope[1]) continue;
    try {
      const d = createDecipheriv('aes-256-gcm', k.aes, iv);
      d.setAAD(Buffer.from(aad, 'utf8'));
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    } catch {
      // wrong key or tampered; try the next candidate
    }
  }
  return null;
}

/**
 * Opens a v1 envelope with any key in the ring.
 * @param envelope Bytes from `seal`.
 * @param aad Must equal the `aad` it was sealed with.
 * @returns The plaintext.
 * @throws Error (no detail) on a wrong key, wrong AAD, tampering or a malformed envelope.
 */
export function open(envelope: Buffer, aad: string): string {
  const pt = tryOpen(envelope, aad, keyring());
  if (pt === null) throw new Error('envelope failed authentication');
  return pt;
}

/**
 * HMAC-SHA256 under the derived HMAC subkey (primary key).
 * @returns 32-byte MAC.
 */
export function hmac(data: string | Buffer): Buffer {
  return createHmac('sha256', keyring()[0]!.mac).update(data).digest();
}

/**
 * HMAC under every ring key, primary first, for verifying MACs minted before a rotation.
 * @returns One 32-byte MAC per key.
 */
export function hmacAll(data: string | Buffer): Buffer[] {
  return keyring().map((k) => createHmac('sha256', k.mac).update(data).digest());
}

/** AAD for a secret (C1): the name, plus the provider for `ai_key` (v0.4). */
async function aadFor(name: SecretName, db?: Db): Promise<string> {
  if (name !== 'ai_key') return name;
  const [row] = await query<{ value: Partial<AiConfig> }>("select value from app_settings where key = 'ai'", [], db);
  const p = row?.value?.provider;
  return `ai_key|${p === 'anthropic' || p === 'openai' ? p : 'none'}`;
}

/** Opens a stored secret under its current AAD; null if absent or no longer valid. */
async function openStored(name: SecretName): Promise<{ value: string; updatedAt: Date } | null> {
  const [row] = await query<{ envelope: Buffer; updated_at: Date }>('select envelope, updated_at from app_secrets where name = $1', [name]);
  if (!row) return null;
  const value = tryOpen(row.envelope, await aadFor(name), keyring());
  return value === null ? null : { value, updatedAt: row.updated_at };
}

/**
 * C6 env fallback. `AI_API_KEY` counts only while `AI_PROVIDER` names the configured provider (N5), so
 * flipping the provider in the admin UI can never ship the operator's key to the other vendor.
 */
async function envValue(name: SecretName): Promise<string | null> {
  const env = ENV_FALLBACK[name];
  const v = env ? process.env[env] : undefined;
  if (!v) return null;
  if (name === 'ai_key') {
    const bound = process.env.AI_PROVIDER?.trim();
    if ((bound !== 'anthropic' && bound !== 'openai') || (await aadFor('ai_key')) !== `ai_key|${bound}`) return null;
  }
  return v;
}

/**
 * Plaintext of a secret, in-process only (C4): never log, return or embed it in errors.
 * DB envelope first (an envelope that no longer opens, e.g. `ai_key` after a provider change,
 * counts as not configured), else the C6 env fallback.
 * @returns The value, or null if not configured.
 */
export async function getSecret(name: SecretName): Promise<string | null> {
  if (!NAMES.includes(name)) return null;
  return (await openStored(name))?.value ?? (await envValue(name));
}

/** Audit context and optional transaction for secret writes. */
export type SecretWriteOpts = { ipPrefix?: string | null; db?: PoolClient };

const inTx = <T>(db: PoolClient | undefined, fn: (c: PoolClient) => Promise<T>): Promise<T> => (db ? fn(db) : tx(fn));

/**
 * Sets or replaces a secret (C4 write-only) and audits it without the value (C5).
 * Step-up is enforced by the admin route, not here.
 * @param name Secret to set.
 * @param value Plaintext, 1..8192 chars.
 * @param actorId Admin making the change (null for CLI).
 * @param o.db Run inside the caller's transaction (e.g. push setup); else its own.
 */
export async function setSecret(name: SecretName, value: string, actorId: string | null, o: SecretWriteOpts = {}): Promise<void> {
  if (!NAMES.includes(name)) throw new HttpError('bad_request', 400, 'unknown secret');
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_SECRET) throw new HttpError('bad_request', 400, 'secret value must be 1..8192 chars');
  await inTx(o.db, async (c) => {
    const aad = await aadFor(name, c);
    await query(
      `insert into app_secrets (name, envelope, aad_context, updated_by, updated_at) values ($1, $2, $3, $4, now())
       on conflict (name) do update set envelope = excluded.envelope, aad_context = excluded.aad_context,
         updated_by = excluded.updated_by, updated_at = now()`,
      [name, seal(value, aad), aad, actorId],
      c,
    );
    await audit({ action: 'secret.set', actorId, ipPrefix: o.ipPrefix ?? null, target: name }, c);
  });
}

/**
 * Deletes a stored secret (env fallback, if any, then applies) and audits it (C5).
 * @param name Secret to delete.
 * @param actorId Admin making the change (null for CLI).
 */
export async function deleteSecret(name: SecretName, actorId: string | null, o: SecretWriteOpts = {}): Promise<void> {
  await inTx(o.db, async (c) => {
    await query('delete from app_secrets where name = $1', [name], c);
    await audit({ action: 'secret.delete', actorId, ipPrefix: o.ipPrefix ?? null, target: name }, c);
  });
}

/**
 * C4: the only read of secrets that leaves the process. Never contains values.
 * @returns One status per known secret name.
 */
export async function secretStatus(): Promise<SecretStatus[]> {
  const out: SecretStatus[] = [];
  for (const name of NAMES) {
    const db = await openStored(name);
    const env = !db && (await envValue(name)) !== null;
    out.push(
      db
        ? { name, configured: true, source: 'db', updatedAt: db.updatedAt.toISOString() }
        : { name, configured: env, source: env ? 'env' : null, updatedAt: null },
    );
  }
  return out;
}

/**
 * C3: re-seals every `app_secrets` envelope and `users.totp_secret_enc` under the primary key in one
 * transaction, then re-opens every resealed row under the primary key alone. Rows no ring key opens are
 * left untouched and reported.
 * @returns Count resealed and the leftover row labels (`app_secrets:<name>`, `users:<id>`).
 */
export async function rekey(): Promise<{ resealed: number; leftovers: string[] }> {
  const primary = [keyring()[0]!];
  return tx(async (c) => {
    const rows = [
      ...(await query<{ label: string; aad: string; env: Buffer; table: 's' | 'u'; key: string }>(
        `select 'app_secrets:' || name as label, aad_context as aad, envelope as env, 's' as table, name as key
           from app_secrets for update`, [], c)),
      ...(await query<{ label: string; aad: string; env: Buffer; table: 's' | 'u'; key: string }>(
        `select 'users:' || id as label, 'totp|' || id as aad, totp_secret_enc as env, 'u' as table, id::text as key
           from users where totp_secret_enc is not null for update`, [], c)),
    ];
    const leftovers: string[] = [];
    let resealed = 0;
    for (const r of rows) {
      const pt = tryOpen(r.env, r.aad, keyring());
      if (pt === null) {
        leftovers.push(r.label);
        continue;
      }
      const env = seal(pt, r.aad);
      if (tryOpen(env, r.aad, primary) !== pt) throw new Error(`rekey verification failed for ${r.label}`);
      await query(
        r.table === 's' ? 'update app_secrets set envelope = $1 where name = $2' : 'update users set totp_secret_enc = $1 where id = $2::uuid',
        [env, r.key],
        c,
      );
      resealed++;
    }
    // Verify what is now stored, not what we meant to store.
    const check = await query<{ label: string; aad: string; env: Buffer }>(
      `select 'app_secrets:' || name as label, aad_context as aad, envelope as env from app_secrets
       union all select 'users:' || id, 'totp|' || id, totp_secret_enc from users where totp_secret_enc is not null`, [], c);
    for (const r of check) {
      if (!leftovers.includes(r.label) && tryOpen(r.env, r.aad, primary) === null) throw new Error(`rekey verification failed for ${r.label}`);
    }
    return { resealed, leftovers };
  });
}
