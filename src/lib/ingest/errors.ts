import type { FailReason } from '@/lib/types';

/** 403/429 or robots.txt disallow: never retried around (S-rules: no bot-protection evasion). */
export class BlockedError extends Error {
  constructor(message = 'blocked') {
    super(message);
    this.name = 'BlockedError';
  }
}

/** v0.22: Amazon answered with its robot check / CAPTCHA page. Never solved or retried around: the listing is `blocked` at once. */
export class RobotCheckError extends BlockedError {
  constructor() {
    super("Amazon showed a robot check; we don't solve those");
  }
}

/** 404/410, or a page we deliberately don't support. */
export class GoneError extends Error {
  constructor(message = 'gone') {
    super(message);
    this.name = 'GoneError';
  }
}

/** v0.18: the product page body itself exceeded MAX_HTML_BYTES (thrown only by the JSON-LD page fetch). Counts toward `unsupported`. */
export class PageTooLargeError extends Error {
  constructor(message = 'product page too large') {
    super(message);
    this.name = 'PageTooLargeError';
  }
}

/**
 * Error text safe to store or log (C2-4): query strings stripped from URLs, credential-looking
 * `key=value` pairs and bearer tokens redacted, capped.
 */
export function safeMessage(err: unknown, max = 500): string {
  const raw = String((err as Error)?.message ?? err).slice(0, 4000);
  return raw
    .replace(/(https?:\/\/[^\s?"'<>]*)\?[^\s"'<>]*/gi, '$1')
    .replace(/(^|[^a-z0-9])([a-z_-]*(?:token|secret|key)|password|authorization)=[^\s&"'<>]+/gi, '$1$2=[redacted]')
    .replace(/\bbearer\s+[\w.~+/=^#-]+/gi, 'bearer [redacted]')
    .slice(0, max);
}


/**
 * Maps a page-check failure to its `fail_reason` by error type (messages only to split robots.txt from 403/429,
 * and adapter "no product" from other errors).
 * @param err What `extract` (or the R1 final-URL check) threw.
 */
export function failReasonOf(err: unknown): FailReason {
  const e = err as { name?: unknown; reason?: unknown; message?: unknown } | null;
  const msg = typeof e?.message === 'string' ? e.message : '';
  if (err instanceof BlockedError) return /^robots\.txt/.test(msg) ? 'robots' : 'blocked';
  if (err instanceof PageTooLargeError) return 'too_large';
  if (err instanceof GoneError) return /redirect/i.test(msg) ? 'redirect' : 'not_found';
  // the store's address isn't one we connect to: say "couldn't connect", not "redirects" (review L10)
  if (e?.name === 'UnsafeTargetError') return 'network';
  if (e?.name === 'SafeFetchError') return e.reason === 'redirect' ? 'redirect' : e.reason === 'too_large' ? 'too_large' : 'network';
  if (/^HTTP \d{3}/.test(msg)) return 'http';
  return /schema\.org Product|no usable|not a Shopify product|missing title\/price|invalid JSON/i.test(msg) ? 'no_product' : 'network';
}
