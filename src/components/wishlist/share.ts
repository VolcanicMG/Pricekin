/** sessionStorage key for a share waiting for the add-item form (this tab only, never sent anywhere). */
export const SHARE_KEY = 'pk_share';

/** What the phone's share sheet handed us, ready for the add-item form. */
export type Shared = { url: string | null; title: string };

const URLS = /https?:\/\/[^\s<>"']+/gi;

/** First http(s) URL in `s`, trailing sentence punctuation dropped; null if none parses. */
function firstHttp(s: string | null | undefined): string | null {
  for (const m of s?.match(URLS) ?? []) {
    try {
      const u = new URL(m.replace(/[),.;:!?]+$/, ''));
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.href.length <= 2048) return u.href;
    } catch {
      // not a URL after all: try the next match
    }
  }
  return null;
}

/**
 * Reads a Web Share Target's GET params. The link comes from `url`, else from `text` (Android apps often put it
 * there). The title is the shared `title`, else the text with links removed. Data only; the server validates the URL.
 * @returns The link (or null) and a title of at most 300 characters (may be empty).
 */
export function parseShare(p: { title?: string | null; text?: string | null; url?: string | null }): Shared {
  const url = firstHttp(p.url) ?? firstHttp(p.text);
  const rest = (p.text ?? '').replace(URLS, ' ').replace(/\s+/g, ' ').trim();
  return { url, title: (p.title?.trim() || rest).slice(0, 300) };
}

/** Takes (and clears) a pending share from this tab; null when there is none or it is malformed. */
export function takeShare(): Shared | null {
  try {
    const raw = sessionStorage.getItem(SHARE_KEY);
    sessionStorage.removeItem(SHARE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Shared>;
    return { url: typeof v.url === 'string' ? firstHttp(v.url) : null, title: typeof v.title === 'string' ? v.title.slice(0, 300) : '' };
  } catch {
    return null;
  }
}

/** True while a share is waiting (login sends the user to their wishlist instead of Tracking). */
export function hasShare(): boolean {
  try {
    return sessionStorage.getItem(SHARE_KEY) !== null;
  } catch {
    return false;
  }
}
