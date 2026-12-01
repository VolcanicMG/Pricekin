import type { ApiError, ErrorCode } from '@/lib/types';

const DEFAULT_STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthenticated: 401,
  not_found: 404,
  rate_limited: 429,
  busy: 503,
  locked: 423,
  csrf: 403,
  step_up_required: 403,
  totp_required: 403,
  totp_code_required: 401,
  totp_enroll_required: 403,
  pending_approval: 403,
  invalid_invite: 400,
  conflict: 409,
  // v0.12: a grab's intent no longer matches the item's claim (someone claimed or released it); refresh.
  claim_changed: 409,
  // v0.18: the user is at MAX_TRACKED_PER_USER; the UI links to the tracked list.
  track_limit: 409,
  ai_unavailable: 503,
  internal: 500,
};

/** A typed API error (H9). Throw it anywhere under `route()`; the message is user-safe text. */
export class HttpError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  /** Extra response headers, e.g. `Retry-After` for 429/503. */
  readonly headers: Record<string, string>;

  constructor(code: ErrorCode, status: number = DEFAULT_STATUS[code], message: string = code, headers: Record<string, string> = {}) {
    super(message);
    this.name = 'HttpError';
    this.code = code;
    this.status = status;
    this.headers = headers;
  }
}

/**
 * Maps any throw to a JSON error response. Unknown errors are logged and returned as a
 * generic `internal` so nothing leaks (H9).
 * @param err Whatever was thrown.
 * @returns The error `Response` (headers are completed by `route()`).
 */
export function toErrorResponse(err: unknown): Response {
  const e = err instanceof HttpError ? err : null;
  if (!e) console.error('unhandled route error', err);
  const body: ApiError = { error: { code: e?.code ?? 'internal', message: e?.message ?? 'internal' } };
  return Response.json(body, { status: e?.status ?? 500, headers: e?.headers });
}
