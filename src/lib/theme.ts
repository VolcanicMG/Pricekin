// Theme preference: shared by the root layout (server) and the toggle (client). No DB, just a cookie.

/** Cookie holding the preference. Not HttpOnly: the client toggle writes it. */
export const THEME_COOKIE = 'pk_theme';

export type ThemePref = 'system' | 'light' | 'dark';

export const THEME_PREFS: readonly ThemePref[] = ['system', 'light', 'dark'];

/** Browser chrome colour per mode (matches `--bg`). */
export const THEME_COLOR = { light: '#f7f2e7', dark: '#12201b' } as const;

/** Validates a raw cookie value; anything unknown means `system`. */
export const parseThemePref = (v: string | null | undefined): ThemePref => (v === 'light' || v === 'dark' ? v : 'system');
