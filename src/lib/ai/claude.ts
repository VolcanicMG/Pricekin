import 'server-only';
import { safeFetch, SafeFetchError } from '@/lib/net/safeFetch';

const URL_MESSAGES = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21';
// one request of a web-search turn (the caller caps the whole turn); responses keep search results out (response_inclusion)
const TIMEOUT_MS = 150_000;
const MAX_BYTES = 4 * 1024 * 1024;

/** Why a Claude call failed, as a code only: never the key, the request or the response body (C4, S1b). */
export type AiErrorKind = 'auth' | 'rate_limited' | 'bad_request' | 'overloaded' | 'unavailable' | 'bad_response';

/** A failed Claude call. `kind` is all that is logged, stored or shown. */
export class AiError extends Error {
  override name = 'AiError';
  constructor(readonly kind: AiErrorKind) {
    super(`claude: ${kind}`);
  }
}

/** A Messages API response, kept as plain JSON: callers read only the fields they validate. */
export type ClaudeResponse = Record<string, unknown>;

/**
 * One Messages API request. Production: {@link callClaude}; tests inject a fake (no live API in tests).
 * @param betas `anthropic-beta` values (e.g. server-side fallbacks).
 */
export type ClaudeCall = (key: string, body: Record<string, unknown>, signal: AbortSignal, betas?: string[]) => Promise<ClaudeResponse>;

const kindOf = (status: number): AiErrorKind =>
  status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limited' : status === 400 || status === 404 || status === 413 ? 'bad_request' : status === 529 ? 'overloaded' : 'unavailable';

/**
 * `POST https://api.anthropic.com/v1/messages` through safeFetch (S1/S1b): the vetted agent, `redirect:'error'`,
 * `x-api-key` allowed to this one host only, 150 s, 4 MB. No SDK (v0.31: no new dependency).
 * @throws AiError with a status-derived kind; nothing else leaves this function.
 */
export const callClaude: ClaudeCall = async (key, body, signal, betas = []) => {
  let res: Response;
  try {
    res = await safeFetch(URL_MESSAGES, {
      method: 'POST',
      redirect: 'error',
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      signal,
      headers: {
        'x-api-key': key,
        'anthropic-version': API_VERSION,
        'content-type': 'application/json',
        ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    console.warn(`ai: request failed (${e instanceof SafeFetchError ? e.reason : 'error'})`);
    throw new AiError('unavailable');
  }
  if (!res.ok) {
    console.warn(`ai: answered ${res.status}`);
    throw new AiError(kindOf(res.status));
  }
  try {
    const json: unknown = await res.json();
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not an object');
    return json as ClaudeResponse;
  } catch {
    throw new AiError('bad_response');
  }
};
