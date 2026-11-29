/**
 * The only way a stored URL reaches an `href` (H10): http(s) only.
 * @returns The normalized URL, or null for anything else (javascript:, data:, garbage).
 */
export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}
