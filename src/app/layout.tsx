import type { ReactNode } from 'react';

export const metadata = { title: 'Pricekin' };
// H8: per-request CSP nonce means no static rendering.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
