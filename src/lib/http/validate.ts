import { HttpError } from './errors';

/** Parses an untrusted value into `T` or throws `HttpError('bad_request')` (H10). */
export type Validator<T> = (v: unknown, path?: string) => T;

/** The output type of a validator or an `obj` shape. */
export type Infer<V> = V extends Validator<infer T> ? T : never;

const bad = (path: string, why: string): never => {
  throw new HttpError('bad_request', 400, `${path || 'body'}: ${why}`);
};

// C0/C1 controls except \t \n, bidi marks (ALM, LRM, RLM), overrides and isolates (H10).
const STRIP = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * A string, NFC-normalized with control/bidi characters stripped, then length-checked.
 * @param o.max Required cap (H10: every string is capped).
 * @param o.min Minimum length after cleaning (default 0).
 */
export const str = (o: { max: number; min?: number }): Validator<string> => (v, path = '') => {
  if (typeof v !== 'string') return bad(path, 'expected string');
  const s = v.normalize('NFC').replace(STRIP, '');
  if (s.length < (o.min ?? 0) || s.length > o.max) return bad(path, `length must be ${o.min ?? 0}..${o.max}`);
  return s;
};

/** An integer within [min, max]. Accepts numeric strings (query params). */
export const int = (o: { min: number; max: number }): Validator<number> => (v, path = '') => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < o.min || n > o.max) return bad(path, `expected integer ${o.min}..${o.max}`);
  return n;
};

/** A boolean (also `'true'`/`'false'` for query params). */
export const bool = (): Validator<boolean> => (v, path = '') => {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  return bad(path, 'expected boolean');
};

/** One of a fixed set of string literals. */
export const oneOf = <const T extends readonly string[]>(values: T): Validator<T[number]> => (v, path = '') =>
  typeof v === 'string' && values.includes(v) ? (v as T[number]) : bad(path, `expected one of ${values.join('|')}`);

/** An absolute http(s) URL, returned normalized. R1 cleaning is the caller's job. */
export const url = (o: { max: number } = { max: 2048 }): Validator<string> => (v, path = '') => {
  const s = str(o)(v, path);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return bad(path, 'expected URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return bad(path, 'expected http(s) URL');
  if (u.username || u.password) return bad(path, 'credentials not allowed in URL');
  return u.href;
};

/** Makes a field optional: `undefined` passes through, `null` does not. */
export const opt = <T>(inner: Validator<T>): Validator<T | undefined> => (v, path) => (v === undefined ? undefined : inner(v, path));

/** Allows `null` as well as the inner type. */
export const nullable = <T>(inner: Validator<T>): Validator<T | null> => (v, path) => (v === null ? null : inner(v, path));

type Shape = Record<string, Validator<unknown>>;
type ObjOut<S extends Shape> = { [K in keyof S as undefined extends Infer<S[K]> ? never : K]: Infer<S[K]> } & {
  [K in keyof S as undefined extends Infer<S[K]> ? K : never]?: Infer<S[K]>;
};

/**
 * A plain object matching `shape`. `strict: true` (the H10 default for bodies) rejects unknown keys.
 * @returns A new object containing only the shape's keys.
 */
export const obj = <S extends Shape>(shape: S, o: { strict: boolean } = { strict: true }): Validator<ObjOut<S>> => (v, path = '') => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad(path, 'expected object');
  const input = v as Record<string, unknown>;
  if (o.strict) {
    for (const k of Object.keys(input)) if (!Object.hasOwn(shape, k)) bad(path ? `${path}.${k}` : k, 'unknown field');
  }
  const out: Record<string, unknown> = {};
  for (const [k, fn] of Object.entries(shape)) {
    const val = fn(input[k], path ? `${path}.${k}` : k);
    if (val !== undefined) out[k] = val;
  }
  return out as ObjOut<S>;
};

/** An array of at most `max` items, each validated by `inner`. */
export const arr = <T>(inner: Validator<T>, o: { max: number }): Validator<T[]> => (v, path = '') => {
  if (!Array.isArray(v)) return bad(path, 'expected array');
  if (v.length > o.max) return bad(path, `at most ${o.max} items`);
  return v.map((x, i) => inner(x, `${path}[${i}]`));
};

/**
 * Reads and validates a JSON request body (64 KB cap mirrors nginx `client_max_body_size`).
 * @returns The validated body.
 */
export async function body<T>(req: Request, v: Validator<T>): Promise<T> {
  const text = await req.text();
  if (text.length > 65536) bad('', 'body too large');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return bad('', 'invalid JSON');
  }
  return v(data);
}
