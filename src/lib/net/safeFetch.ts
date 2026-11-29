import 'server-only';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';
import type { GetVettedDispatcher, SafeFetch } from '@/lib/types';

/** Policy rejections (blocked address/URL, redirect rules, size cap). Network errors pass through as-is. */
export class SafeFetchError extends Error {
  override name = 'SafeFetchError';
}

const UA = 'Pricekin/0.1 (+self-hosted price tracker)';
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 5_000;
const MAX_BYTES = 2 * 1024 * 1024;
const STRIP_HEADERS = new Set(['cookie', 'authorization', 'proxy-authorization', 'host', 'user-agent']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

const BLOCKED_V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ['255.255.255.255', 32],
];
// Everything outside 2000::/3 is already refused; these are listed for explicitness.
const BLOCKED_V6: [string, number][] = [
  ['::', 128], ['::1', 128], ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['5f00::', 16],
  ['fc00::', 7], ['fd00:ec2::254', 128], ['fe80::', 10], ['ff00::', 8],
];

// Separate lists: BlockList matches v4 lookups against v6 rules (::ffff:0:0/96 would catch all v4).
const blocked4 = new BlockList();
for (const [net, p] of BLOCKED_V4) blocked4.addSubnet(net, p, 'ipv4');
const blocked6 = new BlockList();
for (const [net, p] of BLOCKED_V6) blocked6.addSubnet(net, p, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

/**
 * True only for a global unicast IP. v6 must sit in 2000::/3 and outside every special range;
 * all v4-embedding forms (mapped, compat, NAT64, 6to4, Teredo) are refused outright, as are zone IDs.
 * @param ip a bare IP string (no brackets)
 * @returns whether outbound connections to it are allowed
 */
export function isGlobalUnicast(ip: string): boolean {
  if (ip.includes('%')) return false;
  const fam = isIP(ip);
  if (fam === 4) return !blocked4.check(ip, 'ipv4');
  if (fam === 6) return globalV6.check(ip, 'ipv6') && !blocked6.check(ip, 'ipv6');
  return false;
}

type Resolve = (host: string, opts: { all: true }, cb: (err: NodeJS.ErrnoException | null, addrs: LookupAddress[]) => void) => void;

/**
 * A `net.connect` lookup that resolves every family, fails if ANY address is refused by `vet`,
 * and hands the connector only those vetted addresses (so nothing re-resolves).
 * @param vet address predicate
 * @param resolve injectable resolver (tests); defaults to `dns.lookup`
 */
export function createLookup(vet: (ip: string) => boolean, resolve: Resolve = dnsLookup): LookupFunction {
  return (hostname, options, cb) => {
    resolve(hostname, { all: true }, (err, addrs) => {
      if (err) return cb(err, '', 0);
      if (!addrs.length || addrs.some((a) => !vet(a.address))) {
        return cb(new SafeFetchError(`blocked address for ${hostname}`), '', 0);
      }
      const fam = options.family === 4 || options.family === 6 ? options.family : 0;
      const out = fam ? addrs.filter((a) => a.family === fam) : addrs;
      const first = out[0];
      if (!first) return cb(new SafeFetchError(`no IPv${fam} address for ${hostname}`), '', 0);
      if (options.all) cb(null, out);
      else cb(null, first.address, first.family);
    });
  };
}

type Policy = { vet: (ip: string) => boolean; anyPort?: boolean };
const REAL: Policy = { vet: isGlobalUnicast };

/**
 * Parses and vets one hop: http(s) only, scheme-default port only, no credentials, IP-literal hosts
 * vetted before connecting, and never https→http when `from` (the previous hop) is given.
 * @param target absolute URL, or a Location header resolved against `from`
 * @param from the URL that redirected here, if any
 * @param policy test seam; production uses the real vetting
 * @returns the parsed URL
 */
export function vetUrl(target: string, from?: URL, policy: Policy = REAL): URL {
  let u: URL;
  try {
    u = new URL(target, from);
  } catch {
    throw new SafeFetchError('invalid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SafeFetchError('scheme not allowed');
  if (from?.protocol === 'https:' && u.protocol === 'http:') throw new SafeFetchError('https→http redirect');
  if (u.username || u.password) throw new SafeFetchError('credentials in URL');
  // WHATWG blanks the scheme-default port, so any explicit port (incl. https:80) is refused.
  if (u.port !== '' && !policy.anyPort) throw new SafeFetchError('port not allowed');
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1');
  if (!host) throw new SafeFetchError('empty host');
  if (isIP(host) && !policy.vet(host)) throw new SafeFetchError('blocked address');
  return u;
}

/**
 * Drains a response body into memory, aborting once more than `max` (decoded) bytes arrive.
 * @param res an undici response
 * @param max byte cap
 * @param abort called before throwing, to tear down the connection
 */
export async function readCapped(
  res: { body: AsyncIterable<Uint8Array> | null },
  max: number,
  abort?: () => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let n = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      n += chunk.byteLength;
      if (n > max) {
        abort?.();
        throw new SafeFetchError(`body exceeds ${max} bytes`);
      }
      chunks.push(chunk);
    }
  }
  return new Uint8Array(Buffer.concat(chunks)) as Uint8Array<ArrayBuffer>;
}

function build(dispatcher: Dispatcher, policy: Policy, timeoutMs: number): SafeFetch {
  return async (url, opts = {}) => {
    const max = opts.maxBytes ?? MAX_BYTES;
    if (!Number.isSafeInteger(max) || max < 0) throw new SafeFetchError('invalid maxBytes');
    const headers: Record<string, string> = { 'user-agent': UA };
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      if (!STRIP_HEADERS.has(k.toLowerCase())) headers[k] = v;
    }
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(timeoutMs), ...(opts.signal ? [opts.signal] : [])]);
    let method: string = opts.method ?? 'GET';
    let body = opts.body;
    let current = vetUrl(url, undefined, policy);

    for (let hop = 0; ; hop++) {
      let res;
      try {
        res = await undiciFetch(current, { method, body, headers, redirect: 'manual', dispatcher, signal });
      } catch (e) {
        // Lookup rejections surface as fetch's TypeError cause.
        if ((e as { cause?: unknown }).cause instanceof SafeFetchError) throw (e as { cause: SafeFetchError }).cause;
        throw e;
      }
      const location = res.headers.get('location');
      if (REDIRECTS.has(res.status) && location !== null) {
        await res.body?.cancel();
        if (hop === MAX_REDIRECTS) throw new SafeFetchError('too many redirects');
        current = vetUrl(location, current, policy);
        if (res.status === 303 ? method !== 'HEAD' : res.status <= 302 && method === 'POST') {
          method = 'GET';
          body = undefined;
        }
        continue;
      }
      const bytes = await readCapped(res, max, () => ac.abort());
      const out = new Headers();
      for (const [k, v] of res.headers) out.append(k, v);
      // The body is already decoded; these would now lie.
      out.delete('content-encoding');
      out.delete('content-length');
      return new Response(NULL_BODY.has(res.status) || method === 'HEAD' ? null : bytes, {
        status: res.status,
        statusText: res.statusText,
        headers: out,
      });
    }
  };
}

const agent = new Agent({ connect: { lookup: createLookup(isGlobalUnicast) } });

/**
 * The only outbound HTTP for user-influenced URLs (S1): vetted-address undici Agent, http(s) on the
 * scheme-default port, manual redirects (≤3, each re-vetted, never https→http), one 5 s budget across
 * all hops (merged with `opts.signal`), cookie/auth/host headers stripped, fixed UA, no proxy env.
 * The returned Response is fully buffered: at most `opts.maxBytes` (default 2 MB) of decoded body,
 * with `content-encoding`/`content-length` removed. Throws `SafeFetchError` on any policy rejection.
 */
export const safeFetch: SafeFetch = build(agent, REAL, TIMEOUT_MS);

/**
 * The S1 vetted Agent itself, for clients that need custom headers on fixed public URLs (AI, web push).
 * It vets DNS only: callers must pass fixed https URLs, `redirect: 'error'`, their own timeout and cap.
 */
export const getVettedDispatcher: GetVettedDispatcher = () => agent;

/**
 * @internal Test seam only: safeFetch with an injected address predicate, any port, and a short timeout,
 * so tests can hit local servers. Refuses to run in production.
 */
export function _createSafeFetch(policy: Policy, timeoutMs = TIMEOUT_MS): SafeFetch {
  if (process.env.NODE_ENV === 'production') throw new Error('_createSafeFetch is test-only');
  return build(new Agent({ connect: { lookup: createLookup(policy.vet) } }), policy, timeoutMs);
}
