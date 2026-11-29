import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { SwRegister } from '@/components/SwRegister';
import { ThemeSwitch } from '@/components/ThemeSwitch';
import '@/styles/globals.css';
import '@/styles/themes.css';

// Vendored OFL fonts (public/fonts): no network at build or runtime.
const display = localFont({
  src: [
    { path: '../../public/fonts/chakra-petch-500.woff2', weight: '500' },
    { path: '../../public/fonts/chakra-petch-600.woff2', weight: '600' },
    { path: '../../public/fonts/chakra-petch-700.woff2', weight: '700' },
  ],
  variable: '--f-display',
});
const body = localFont({ src: '../../public/fonts/hanken-grotesk-var.woff2', weight: '400 700', variable: '--f-body' });
const mono = localFont({ src: '../../public/fonts/jetbrains-mono-var.woff2', weight: '400 600', variable: '--f-mono' });
// Dev-only theme mockups (ThemeSwitch); not preloaded, so production never downloads them.
const receipt = localFont({
  src: [
    { path: '../../public/fonts/ibm-plex-mono-400.woff2', weight: '400' },
    { path: '../../public/fonts/ibm-plex-mono-600.woff2', weight: '600' },
  ],
  variable: '--f-receipt',
  preload: false,
});
const tag = localFont({ src: '../../public/fonts/nunito-var.woff2', weight: '500 900', variable: '--f-tag', preload: false });
const almanacDisplay = localFont({ src: '../../public/fonts/fraunces-var.woff2', weight: '400 700', variable: '--f-alm-display', preload: false });
const almanacBody = localFont({ src: '../../public/fonts/source-serif-4-var.woff2', weight: '400 600', variable: '--f-alm-body', preload: false });
const fontVars = [display, body, mono, receipt, tag, almanacDisplay, almanacBody].map((f) => f.variable).join(' ');

export const metadata: Metadata = {
  title: { default: 'Pricekin', template: '%s · Pricekin' },
  description: 'Price tracking with visible math, and shared wishlists.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg', apple: '/icon-192.png' },
};
export const viewport: Viewport = { themeColor: '#080b12', width: 'device-width', initialScale: 1 };
// H8: per-request CSP nonce means no static rendering.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVars}>
      <body>
        {children}
        <SwRegister />
        <ThemeSwitch />
      </body>
    </html>
  );
}
