/**
 * The only way a stored URL reaches an `href` (H10): http(s) only, no embedded credentials.
 * @returns The normalized URL, or null for anything else (javascript:, data:, user:pass@, garbage).
 */
export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.username || u.password) return null;
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}
