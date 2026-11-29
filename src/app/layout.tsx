import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { SwRegister } from '@/components/SwRegister';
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
export const viewport: Viewport = { themeColor: '#f7f2e7', width: 'device-width', initialScale: 1 };
// H8: per-request CSP nonce means no static rendering.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        {children}
        <SwRegister />
      </body>
    </html>
  );
}
