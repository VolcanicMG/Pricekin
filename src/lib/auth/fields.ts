import { HttpError } from '@/lib/http/errors';
import { str, type Validator } from '@/lib/http/validate';
import { PASSWORD_MAX, passwordProblem } from './password';

/** Email: one `@`, a dotted domain, ≤254 chars, trimmed. */
export const email: Validator<string> = (v, path) => {
  const s = str({ max: 254, min: 3 })(typeof v === 'string' ? v.trim() : v, path);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError('bad_request', 400, `${path ?? 'email'}: expected email`);
  return s;
};

/** Display name, 1..80 chars after cleaning (matches the users check). */
export const displayName: Validator<string> = (v, path) => {
  const s = str({ max: 80, min: 1 })(typeof v === 'string' ? v.trim() : v, path);
  if (!s) throw new HttpError('bad_request', 400, `${path ?? 'displayName'}: required`);
  return s;
};

/** A password as typed (for checking an existing one). */
export const passwordIn = str({ max: PASSWORD_MAX, min: 1 });

/** A new password that must pass the H3 policy. */
export const newPassword: Validator<string> = (v, path) => {
  const s = passwordIn(v, path);
  const why = passwordProblem(s);
  if (why) throw new HttpError('bad_request', 400, why);
  return s;
};

/** A 6-digit TOTP code or a recovery code. */
export const factorCode = str({ max: 32, min: 1 });
