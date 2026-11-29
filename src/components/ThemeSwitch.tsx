'use client';
import { useEffect } from 'react';

const THEMES = ['default', 'receipt', 'tag', 'almanac', 'wrapped', 'riso', 'folio', 'sticker'];
// Dev-only design mockups: same gate as fixtures, never active in production builds.
const ON = process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_FIXTURES === '1';

/** `?theme=receipt|tag|almanac|wrapped|riso|folio|sticker|default` → `<html data-theme>`, kept for the tab via sessionStorage. */
export function ThemeSwitch() {
  useEffect(() => {
    if (!ON) return;
    const t = new URLSearchParams(location.search).get('theme') ?? sessionStorage.getItem('pk-theme');
    if (!t || !THEMES.includes(t)) return;
    sessionStorage.setItem('pk-theme', t);
    document.documentElement.dataset.theme = t;
  }, []);
  return null;
}
