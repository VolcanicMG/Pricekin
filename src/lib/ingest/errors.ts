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
