import { HttpError } from './errors';

/**
 * H9: authz failures on items/groups/occasions/reveals are 404, never 403. Use for any
 * "missing or not yours" check so both cases answer identically.
 * @throws HttpError 404 `not_found` when `cond` is falsy.
 */
export function notFoundUnless(cond: unknown): asserts cond {
  if (!cond) throw new HttpError('not_found');
}
