/** 403/429 or robots.txt disallow: never retried around (S-rules: no bot-protection evasion). */
export class BlockedError extends Error {
  constructor(message = 'blocked') {
    super(message);
    this.name = 'BlockedError';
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
