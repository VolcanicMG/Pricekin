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

/** v0.18: the page has no schema.org Product we can read. Counts toward `unsupported` (UNSUPPORTED_AFTER), like a page over MAX_HTML_BYTES. */
export class UnreadableError extends Error {
  constructor(message = 'unreadable page') {
    super(message);
    this.name = 'UnreadableError';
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
