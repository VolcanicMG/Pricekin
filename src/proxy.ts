import { NextResponse, type NextRequest } from 'next/server';

const STATIC_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Pages are dynamic and authed (H8, A10).
  'Cache-Control': 'private, no-store',
};

/**
 * H8: sets security headers and a per-request CSP nonce (passed to the app as request header `x-nonce`).
 * Never does auth. Runs on Next 16's Node runtime; uses Web Crypto only. Sets no CORS headers.
 */
export function proxy(req: NextRequest) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const csp = [
    // React dev mode needs eval for callstacks; production never gets it (H8).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  const headers = new Headers(req.headers);
  headers.set('x-nonce', nonce);
  // Next reads the nonce for its own scripts from the request CSP.
  headers.set('content-security-policy', csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  for (const [k, v] of Object.entries(STATIC_HEADERS)) res.headers.set(k, v);
  return res;
}

// Exact skips only: `/_next/staticX`, `/faviconXico` etc. still get headers (nginx covers the skipped ones).
export const config = {
  matcher: [{ source: '/((?!_next/static/|_next/image$|favicon\\.ico$).*)' }],
};
