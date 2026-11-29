import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { SwRegister } from '@/components/SwRegister';
import '@/styles/globals.css';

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
    <html lang="en" className={`${display.variable} ${body.variable} ${mono.variable}`}>
      <body>
        {children}
        <SwRegister />
      </body>
    </html>
  );
}
