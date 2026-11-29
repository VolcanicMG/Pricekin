import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // H8: no ETag/Last-Modified on pages (nginx also hides them).
  generateEtags: false,
  // S2: no /_next/image proxy; images are served from /api/images/:id
  images: { unoptimized: true },
};

export default nextConfig;
