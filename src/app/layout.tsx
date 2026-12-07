import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import localFont from 'next/font/local';
import { SwRegister } from '@/components/SwRegister';
import { THEME_COLOR, THEME_COOKIE, parseThemePref } from '@/lib/theme';
import '@/styles/globals.css';

// Vendored OFL fonts (public/fonts): no network at build or runtime.
const display = localFont({ src: '../../public/fonts/young-serif-400.woff2', weight: '400', variable: '--f-display' });
const body = localFont({ src: '../../public/fonts/figtree-var.woff2', weight: '400 800', variable: '--f-body' });

export const metadata: Metadata = {
  title: { default: 'Pricekin', template: '%s · Pricekin' },
  description: 'Price tracking with visible math, and shared wishlists.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg', apple: '/icon-192.png' },
};

const themePref = async () => parseThemePref((await cookies()).get(THEME_COOKIE)?.value);

/** Both theme-color metas always render (the toggle rewrites their content); an explicit preference pins both. */
export async function generateViewport(): Promise<Viewport> {
  const pref = await themePref();
  const color = (mode: 'light' | 'dark') => THEME_COLOR[pref === 'system' ? mode : pref];
  return {
    width: 'device-width',
    initialScale: 1,
    viewportFit: 'cover', // lets env(safe-area-inset-*) pad the bars on notched phones
    colorScheme: pref === 'system' ? 'light dark' : pref,
    themeColor: [
      { media: '(prefers-color-scheme: light)', color: color('light') },
      { media: '(prefers-color-scheme: dark)', color: color('dark') },
    ],
  };
}
// H8: per-request CSP nonce means no static rendering.
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const pref = await themePref();
  // System: no data-theme, so CSS follows prefers-color-scheme (no script, no flash).
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`} data-theme={pref === 'system' ? undefined : pref}>
      <body>
        {children}
        <SwRegister />
      </body>
    </html>
  );
}
