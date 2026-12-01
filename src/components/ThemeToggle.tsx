'use client';
import { useSyncExternalStore } from 'react';
import { THEME_COLOR, THEME_COOKIE, THEME_PREFS, parseThemePref, type ThemePref } from '@/lib/theme';

const EVENT = 'pk-theme';
const LABEL: Record<ThemePref, string> = { system: 'System', light: 'Light', dark: 'Dark' };

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
};
const readCookie = () => parseThemePref(document.cookie.match(new RegExp(`(?:^|;\\s*)${THEME_COOKIE}=([^;]*)`))?.[1]);

/** Saves the preference (1-year cookie) and applies it now: `data-theme`, color-scheme and theme-color metas. */
function applyTheme(pref: ThemePref) {
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${THEME_COOKIE}=${pref}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  const root = document.documentElement;
  if (pref === 'system') root.removeAttribute('data-theme');
  else root.dataset.theme = pref;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', pref === 'system' ? 'light dark' : pref);
  for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    m.content = THEME_COLOR[pref === 'system' ? (m.media.includes('dark') ? 'dark' : 'light') : pref];
  }
  window.dispatchEvent(new Event(EVENT));
}

const usePref = (initial: ThemePref) => useSyncExternalStore(subscribe, readCookie, () => initial);

/** System / Light / Dark segmented control (Account page). `initial` is the server-read cookie. */
export function ThemeToggle({ initial }: { initial: ThemePref }) {
  const pref = usePref(initial);
  return (
    <div className="row" role="group" aria-label="Theme" style={{ gap: 4 }}>
      {THEME_PREFS.map((p) => (
        <button key={p} type="button" className={`btn btn-sm ${p === pref ? 'btn-ghost' : ''}`} aria-pressed={p === pref} onClick={() => applyTheme(p)}>
          {LABEL[p]}
        </button>
      ))}
    </div>
  );
}

/** Header icon button: cycles System → Light → Dark. */
export function ThemeCycle({ initial }: { initial: ThemePref }) {
  const pref = usePref(initial);
  const next = THEME_PREFS[(THEME_PREFS.indexOf(pref) + 1) % THEME_PREFS.length]!;
  const label = `Theme: ${LABEL[pref]}. Switch to ${LABEL[next]}`;
  return (
    <button type="button" className="btn btn-icon theme-cycle" aria-label={label} title={label} onClick={() => applyTheme(next)}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {pref === 'light' && <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>}
        {pref === 'dark' && <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />}
        {pref === 'system' && <><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" /></>}
      </svg>
    </button>
  );
}
