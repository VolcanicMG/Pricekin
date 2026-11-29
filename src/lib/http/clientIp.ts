import { isIPv4, isIPv6 } from 'node:net';

/**
 * Client IP from `X-Real-IP` only (H6; nginx overwrites it, the Next port is reachable only from nginx).
 * @returns The address, or `'unknown'` when absent/invalid.
 */
export function clientIp(req: Request): string {
  const ip = req.headers.get('x-real-ip')?.trim() ?? '';
  return isIPv4(ip) || isIPv6(ip) ? ip : 'unknown';
}

/**
 * Rate-limit / audit key for an address: the /32 for v4, the /64 for v6 (H2).
 * @returns e.g. `203.0.113.7/32` or `2001:db8:1:2::/64`; non-IP input is returned unchanged.
 */
export function ipPrefix(ip: string): string {
  if (isIPv4(ip)) return `${ip}/32`;
  if (!isIPv6(ip)) return ip;
  // v4-mapped (::ffff:a.b.c.d) is really v4.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1]) return `${mapped[1]}/32`;
  return `${expandV6(ip).slice(0, 4).join(':')}::/64`;
}

/** Eight lowercase, unpadded hextets for an IPv6 address (no embedded-v4 tail beyond mapped). */
function expandV6(ip: string): string[] {
  const [head = '', tail] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t];
  return groups.map((g) => g.replace(/^0+(?=.)/, ''));
}
