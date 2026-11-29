'use client';
import { useMemo } from 'react';
import { buildMatrix } from '@/lib/qr';

/**
 * Local QR code for an otpauth:// URI, drawn as real <rect> elements (inline SVG, no markup injection).
 * The URI holds the TOTP secret, so it is encoded in-browser only and never sent anywhere.
 *
 * Dark modules sit on a fixed light plate: scanners can't read inverted QRs, so the plate stays white in any theme.
 * Responsive: caps at `max` px and shrinks to the container.
 *
 * @param uri The text to encode.
 * @param max Maximum edge length in px.
 * @param margin Quiet-zone width in modules (spec floor is 4).
 * @returns null if the URI cannot be encoded; the secret is always shown as text too.
 */
export function QrCode({ uri, max = 220, margin = 4 }: { uri: string; max?: number; margin?: number }) {
  const qr = useMemo(() => {
    try {
      const matrix = buildMatrix(uri);
      const modules: { x: number; y: number }[] = [];
      matrix.forEach((row, r) => row.forEach((on, c) => { if (on) modules.push({ x: c + margin, y: r + margin }); }));
      return { dim: matrix.length + margin * 2, modules };
    } catch {
      return null;
    }
  }, [uri, margin]);

  if (!qr) return null;
  return (
    <svg
      viewBox={`0 0 ${qr.dim} ${qr.dim}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR code for your authenticator app"
      style={{ display: 'block', width: '100%', maxWidth: max, height: 'auto', aspectRatio: '1', background: '#fff', border: '1px solid var(--line-2)' }}
    >
      <rect width={qr.dim} height={qr.dim} fill="#fff" />
      <g fill="var(--text)">
        {qr.modules.map(({ x, y }) => <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />)}
      </g>
    </svg>
  );
}
