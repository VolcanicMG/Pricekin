/** 403/429 or robots.txt disallow: never retried around (S-rules: no bot-protection evasion). */
export class BlockedError extends Error {
  constructor(message = 'blocked') {
    super(message);
    this.name = 'BlockedError';
  }
}

/** 404/410, or a page we deliberately don't support (e.g. non-new eBay condition). */
export class GoneError extends Error {
  constructor(message = 'gone') {
    super(message);
    this.name = 'GoneError';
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
    .replace(/\b(api[_-]?key|apikey|token|secret|authorization|password|key)=[^\s&"'<>]+/gi, '$1=[redacted]')
    .replace(/\bbearer\s+[\w.~+/=^#-]+/gi, 'bearer [redacted]')
    .slice(0, max);
}
