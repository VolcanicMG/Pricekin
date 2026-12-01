import 'server-only';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, buildConnector, fetch as undiciFetch, type Dispatcher } from 'undici';
import type { GetVettedDispatcher, SafeFetch } from '@/lib/types';

/**
 * Every safeFetch failure. `reason` is a short code; messages never carry a query string or header value.
 * Reasons: `redirect` (too many, https→http, or any 3xx under `redirect:'error'`), `too_large`, `timeout`, `aborted`,
 * `network`, `bad_option`, plus the UnsafeTargetError ones.
 */
export class SafeFetchError extends Error {
  override name = 'SafeFetchError';
  constructor(readonly reason: string, message: string) {
    super(message);
  }
}

/**
 * The target itself is refused (v0.6/P3-4): bad URL, scheme, port, credentials in the URL, single-label
 * host, non-global IP literal, or DNS → blocked address (also on a redirect hop). Callers map it to `bad_request`.
 */
export class UnsafeTargetError extends SafeFetchError {
  override name = 'UnsafeTargetError';
}

const UA = 'Pricekin/0.1 (+self-hosted price tracker)';
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;
const NEVER_HEADERS = new Set(['cookie', 'proxy-authorization', 'host', 'user-agent']);
const CRED_HEADERS = new Set(['authorization', 'x-api-key', 'crypto-key', 'x-subscription-token']);
// S1b: the only hosts that may receive caller credentials (https, default port).
const AI_HOSTS = new Set(['api.anthropic.com', 'api.openai.com']);
// v0.20: the Brave Search key goes only here, only as `x-subscription-token`.
const BRAVE_HOST = 'api.search.brave.com';
const PUSH_HOSTS = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
const PUSH_SUFFIXES = ['.push.apple.com', '.notify.windows.com'];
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

// v0.20 split deploy: private ranges an operator's own SearXNG may live on (nothing else is added).
const lan4 = new BlockList();
for (const [net, p] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['100.64.0.0', 10]] as const) lan4.addSubnet(net, p, 'ipv4');
const lan6 = new BlockList();
lan6.addAddress('::1', 'ipv6');
lan6.addSubnet('fc00::', 7, 'ipv6');
const metadata6 = new BlockList();
metadata6.addAddress('fd00:ec2::254', 'ipv6');

/**
 * v0.20: global unicast (`isGlobalUnicast`) or a plain LAN/loopback address (RFC 1918, CGNAT, 127/8, ::1, ULA). Still
 * refuses link-local/metadata (169.254/16, fe80::/10, fd00:ec2::254), 0.0.0.0/8, ::, multicast, zone IDs and every
 * v4-embedding v6 form (mapped, compatible, NAT64, 6to4, Teredo). Only the SearXNG client uses it.
 * @param ip a bare IP string (no brackets)
 */
export function isGlobalOrLan(ip: string): boolean {
  if (isGlobalUnicast(ip)) return true;
  if (ip.includes('%')) return false;
  const fam = isIP(ip);
  if (fam === 4) return lan4.check(ip, 'ipv4');
  return fam === 6 && lan6.check(ip, 'ipv6') && !metadata6.check(ip, 'ipv6');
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
        return cb(new UnsafeTargetError('address', `blocked address for ${hostname}`), '', 0);
      }
      const fam = options.family === 4 || options.family === 6 ? options.family : 0;
      const out = fam ? addrs.filter((a) => a.family === fam) : addrs;
      const first = out[0];
      if (!first) return cb(new SafeFetchError('network', `no IPv${fam} address for ${hostname}`), '', 0);
      if (options.all) cb(null, out);
      else cb(null, first.address, first.family);
    });
  };
}

type Policy = { vet: (ip: string) => boolean; anyPort?: boolean; resolve?: Resolve };
const REAL: Policy = { vet: isGlobalUnicast };

/**
 * Parses and vets one hop: http(s) only, scheme-default port only, no credentials, no single-label
 * hosts, IP-literal hosts vetted before connecting, never https→http when `from` (the previous hop) is given.
 * @param target absolute URL, or a Location header resolved against `from`
 * @param from the URL that redirected here, if any
 * @param policy test seam; production uses the real vetting
 * @returns the parsed URL
 * @throws UnsafeTargetError
 */
export function vetUrl(target: string, from?: URL, policy: Policy = REAL): URL {
  let u: URL;
  try {
    u = new URL(target, from);
  } catch {
    throw new UnsafeTargetError('invalid_url', 'unsafe target: invalid URL');
  }
  const no = (reason: string) => new UnsafeTargetError(reason, `unsafe target: ${reason.replace('_', ' ')}`);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw no('scheme');
  if (from?.protocol === 'https:' && u.protocol === 'http:') throw new SafeFetchError('redirect', 'https→http redirect');
  if (u.username || u.password) throw no('credentials');
  // WHATWG blanks the scheme-default port, so any explicit port (incl. https:80) is refused.
  if (u.port !== '' && !policy.anyPort) throw no('port');
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host)) {
    if (!policy.vet(host)) throw no('address');
  } else if (!/[^.]\.[^.]/.test(host)) {
    // `intranet`, `localhost`, `localhost.`: resolved via search domains / hosts, never public.
    throw no('single_label');
  }
  return u;
}

/**
 * Pure pre-check (no DNS, no I/O) for user-submitted URLs, e.g. trackUrl before writing a row.
 * @param url the URL as submitted
 * @throws UnsafeTargetError on a bad scheme/port/credentials, single-label host or non-global IP literal
 */
export function assertSafeTarget(url: string): void {
  vetUrl(url);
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
        throw new SafeFetchError('too_large', `body exceeds ${max} bytes`);
      }
      chunks.push(chunk);
    }
  }
  return new Uint8Array(Buffer.concat(chunks)) as Uint8Array<ArrayBuffer>;
}

/**
 * N1 push-service allowlist: https on 443 to `fcm.googleapis.com`, `updates.push.services.mozilla.com`,
 * `*.push.apple.com` or `*.notify.windows.com`. Wishlist validates subscription endpoints with it.
 * @param url endpoint URL
 */
export function isPushHost(url: string | URL): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const h = u.hostname;
  return u.protocol === 'https:' && u.port === '' && !u.username && !u.password &&
    (PUSH_HOSTS.has(h) || PUSH_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length));
}

/**
 * S1b: which caller credential headers may go to this hop. AI hosts get `authorization`/`x-api-key`;
 * N1 push hosts get only `authorization: vapid …` and `crypto-key`; `api.search.brave.com` gets only
 * `x-subscription-token` (v0.20); anything else, or any
 * cross-origin hop, gets none.
 * @param hop the URL about to be requested
 * @param first the caller's original URL
 * @param creds lower-cased credential headers the caller supplied
 */
export function credentialsFor(hop: URL, first: URL, creds: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (hop.origin !== first.origin || hop.protocol !== 'https:' || hop.port !== '') return out;
  if (AI_HOSTS.has(hop.hostname)) {
    if (creds.authorization !== undefined) out.authorization = creds.authorization;
    if (creds['x-api-key'] !== undefined) out['x-api-key'] = creds['x-api-key'];
  } else if (hop.hostname === BRAVE_HOST) {
    if (creds['x-subscription-token'] !== undefined) out['x-subscription-token'] = creds['x-subscription-token'];
  } else if (isPushHost(hop)) {
    if (creds.authorization !== undefined && /^vapid /i.test(creds.authorization)) out.authorization = creds.authorization;
    if (creds['crypto-key'] !== undefined) out['crypto-key'] = creds['crypto-key'];
  }
  return out;
}

const safeUrl = (u: URL) => u.origin + u.pathname;

function build(dispatcher: Dispatcher, policy: Policy, defaultTimeoutMs: number, follow = true): SafeFetch {
  return async (url, opts = {}) => {
    const max = opts.maxBytes ?? MAX_BYTES;
    if (!Number.isSafeInteger(max) || max < 0) throw new SafeFetchError('bad_option', 'invalid maxBytes');
    const timeoutMs = Math.min(opts.timeoutMs ?? defaultTimeoutMs, MAX_TIMEOUT_MS);
    if (!(timeoutMs > 0)) throw new SafeFetchError('bad_option', 'invalid timeoutMs');
    const base: Record<string, string> = { 'user-agent': UA };
    const creds: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      const lk = k.toLowerCase();
      if (CRED_HEADERS.has(lk)) creds[lk] = v;
      else if (!NEVER_HEADERS.has(lk)) base[k] = v;
    }
    // S1b: credentials only ride calls that can't be redirected.
    if (Object.keys(creds).length && opts.redirect !== 'error') {
      throw new SafeFetchError('bad_option', "credential headers require redirect:'error'");
    }
    const first = vetUrl(url, undefined, policy);
    const headersFor = (u: URL) => ({ ...base, ...credentialsFor(u, first, creds) });

    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(timeoutMs), ...(opts.signal ? [opts.signal] : [])]);
    let method: string = opts.method ?? 'GET';
    let body = opts.body;
    let current = first;
    try {
      for (let hop = 0; ; hop++) {
        const res = await undiciFetch(current, { method, body, headers: headersFor(current), redirect: 'manual', dispatcher, signal });
        if (opts.redirect === 'error' && res.status >= 300 && res.status < 400) {
          await res.body?.cancel();
          throw new SafeFetchError('redirect', `unexpected ${res.status} from ${safeUrl(current)}`);
        }
        const location = res.headers.get('location');
        if (follow && REDIRECTS.has(res.status) && location !== null) {
          await res.body?.cancel();
          if (hop === MAX_REDIRECTS) throw new SafeFetchError('redirect', 'too many redirects');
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
    } catch (e) {
      // Lookup rejections surface as fetch's TypeError cause.
      const cause = (e as { cause?: unknown }).cause;
      if (cause instanceof SafeFetchError) throw cause;
      if (e instanceof SafeFetchError) throw e;
      // Undici messages can echo header values or full URLs: keep only a code (S1b).
      if (opts.signal?.aborted) throw new SafeFetchError('aborted', `aborted: ${safeUrl(current)}`);
      if (signal.aborted) throw new SafeFetchError('timeout', `timed out after ${timeoutMs} ms: ${safeUrl(current)}`);
      const code = (cause as { code?: unknown } | undefined)?.code ?? (e as { code?: unknown }).code;
      const tag = typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : '';
      throw new SafeFetchError('network', `request failed${tag}: ${safeUrl(current)}`);
    }
  };
}

/**
 * The vetted connector: DNS names go through `createLookup`; IP literals (which `net.connect`
 * never passes to a lookup) are vetted here, so the raw dispatcher is safe on its own.
 */
function vettedAgent(vet: (ip: string) => boolean, resolve?: Resolve): Agent {
  const connect = buildConnector({ lookup: createLookup(vet, resolve) });
  return new Agent({
    connect: (opts, cb) => {
      const host = opts.hostname.replace(/^\[(.*)\]$/, '$1');
      if (isIP(host) && !vet(host)) return cb(new UnsafeTargetError('address', 'blocked address'), null);
      connect(opts, cb);
    },
  });
}

const agent = vettedAgent(isGlobalUnicast);

/**
 * The only outbound HTTP for user-influenced URLs and API calls (S1/S1b): vetted-address undici Agent,
 * http(s) on the scheme-default port, manual redirects (≤3, each re-vetted, never https→http) or
 * `redirect:'error'` (any 3xx rejects), one budget across all hops (`timeoutMs`, default 5 s, cap 10 s,
 * merged with `opts.signal`), fixed UA, no proxy env. Cookie/proxy-auth/host headers are always dropped;
 * credential headers (`authorization`, `x-api-key`, `crypto-key`, `x-subscription-token`) require `redirect:'error'` (else
 * rejected) and are sent only per `credentialsFor`: AI hosts, VAPID auth to N1 push hosts (S1b/v0.8), or Brave Search (v0.20);
 * silently dropped for any other host. Web push can therefore deliver through safeFetch directly. The returned Response is fully buffered: at most
 * `opts.maxBytes` (default 2 MB) of decoded body, `content-encoding`/`content-length` removed.
 * @throws UnsafeTargetError for a refused target; SafeFetchError for every other failure
 */
export const safeFetch: SafeFetch = build(agent, REAL, TIMEOUT_MS);

/**
 * safeFetch for ONE hop: same vetting, headers, timeout and byte cap, but a 3xx comes back as-is (with its
 * `Location`) instead of being followed. For callers that drive redirects themselves (politeFetch: robots.txt
 * and host spacing per hop, final URL known); they must re-vet each hop with `vetUrl(location, current)`.
 */
export const safeFetchHop: SafeFetch = build(agent, REAL, TIMEOUT_MS, false);

/**
 * The S1 vetted Agent itself (DNS answers and IP literals both vetted). Prefer safeFetch: raw callers
 * must add their own scheme/port checks, `redirect: 'error'`, timeout and byte cap.
 */
export const getVettedDispatcher: GetVettedDispatcher = () => agent;

/**
 * @internal Test seam only: safeFetch with an injected address predicate, resolver, any port, and a default
 * timeout, so unit tests can hit local servers. Refuses to run outside vitest; lint bans importing it (P3-3).
 */
export function _createSafeFetch(policy: Policy, timeoutMs = TIMEOUT_MS, follow = true): SafeFetch {
  if (process.env.VITEST !== 'true' || process.env.NODE_ENV === 'production') throw new Error('_createSafeFetch is test-only');
  return build(vettedAgent(policy.vet, policy.resolve), policy, timeoutMs, follow);
}
