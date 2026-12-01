import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { fetch as undiciFetch } from 'undici';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  _createSafeFetch, assertSafeTarget, createLookup, credentialsFor, getVettedDispatcher, isGlobalOrLan, isGlobalUnicast, isPushHost, safeFetch,
  SafeFetchError, UnsafeTargetError, vetUrl,
} from './safeFetch';

/** Resolves to the rejection so reason/message can be asserted. */
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected rejection'); }, (e: unknown) => e as SafeFetchError);

const v4int = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const v4str = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
function v6big(ip: string): bigint {
  const [head = '', tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const parts = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return parts.reduce((n, p) => (n << 16n) | BigInt(parseInt(p, 16)), 0n);
}
const v6str = (n: bigint) => Array.from({ length: 8 }, (_, i) => ((n >> BigInt((7 - i) * 16)) & 0xffffn).toString(16)).join(':');

// Independent copy of the brief's ranges: first and last address of each must be refused.
const V4 = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24',
  '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4',
  '240.0.0.0/4', '255.255.255.255/32'];
const V6 = ['::/128', '::1/128', '::ffff:0:0/96', '64:ff9b::/96', '64:ff9b:1::/48', '2002::/16', '2001::/32', '2001:db8::/32',
  'fc00::/7', 'fe80::/10', 'ff00::/8', '100::/64', 'fd00:ec2::254/128'];

describe('isGlobalUnicast', () => {
  it.each(V4)('refuses both ends of %s', (cidr) => {
    const [net = '', p] = cidr.split('/');
    const first = v4int(net);
    const last = first + 2 ** (32 - Number(p)) - 1;
    expect(isGlobalUnicast(v4str(first))).toBe(false);
    expect(isGlobalUnicast(v4str(last))).toBe(false);
  });

  it.each(V6)('refuses both ends of %s', (cidr) => {
    const [net = '', p] = cidr.split('/');
    const first = v6big(net);
    const last = first | ((1n << BigInt(128 - Number(p))) - 1n);
    expect(isGlobalUnicast(v6str(first))).toBe(false);
    expect(isGlobalUnicast(v6str(last))).toBe(false);
  });

  it.each([
    '1.1.1.1', '8.8.8.8', '9.255.255.255', '11.0.0.0', '100.63.255.255', '100.128.0.0', '126.255.255.255', '128.0.0.0',
    '169.253.255.255', '169.255.0.0', '172.15.255.255', '172.32.0.0', '192.0.1.0', '192.0.3.0', '192.88.98.255',
    '192.88.100.0', '192.167.255.255', '192.169.0.0', '198.17.255.255', '198.20.0.0', '198.51.99.255', '198.51.101.0',
    '203.0.112.255', '203.0.114.0', '223.255.255.255',
    '2606:4700::1111', '2001:4860:4860::8888', '2001:200::1', '2001:db7:ffff::1', '2001:db9::', '2003::1', '2a00:1450::1',
  ])('allows public %s', (ip) => expect(isGlobalUnicast(ip)).toBe(true));

  it.each([
    // v4 embedded anywhere: mapped (both notations), compat, NAT64, 6to4, Teredo — even with a public v4 inside.
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:8.8.8.8', '::127.0.0.1', '::8.8.8.8', '64:ff9b::a9fe:a9fe', '64:ff9b::808:808',
    '2002:7f00:1::', '2002:808:808::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    // non-2000::/3 space and zone IDs
    '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '4000::1', 'fe80::1%eth0', '2606:4700::1111%eth0', 'fe80::1%1',
    // not IPs
    '', 'localhost', '127.1', '2130706433', '0x7f000001', '1.2.3.4.5',
  ])('refuses %s', (ip) => expect(isGlobalUnicast(ip)).toBe(false));
});

describe('vetUrl', () => {
  it.each([
    'http://2130706433/', 'http://0177.0.0.1/', 'http://0x7f.1/', 'http://127.1/', 'http://0x7f000001/', 'http://017700000001/',
    'http://0/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://169.254.169.254/latest/',
    'http://[fd00:ec2::254]/', 'http://[64:ff9b::a9fe:a9fe]/', 'http://10.1/', 'http://3232235777/',
  ])('refuses encoded private literal %s', (u) => expect(() => vetUrl(u)).toThrow(UnsafeTargetError));

  it.each([
    'http://example.com:8080/', 'https://example.com:80/', 'http://example.com:443/', 'http://user:pass@example.com/',
    'http://user@example.com/', 'file:///etc/passwd', 'ftp://example.com/', 'data:text/plain,hi', 'javascript:alert(1)',
    'gopher://example.com/', 'not a url', 'http://[fe80::1%25eth0]/', 'http://intranet/', 'http://localhost/',
    'http://localhost./', 'https://printer.:443/', 'http://.example/',
  ])('refuses %s', (u) => expect(() => vetUrl(u)).toThrow(UnsafeTargetError));

  it('accepts default and explicit-default ports', () => {
    expect(vetUrl('https://example.com/a?b').href).toBe('https://example.com/a?b');
    expect(vetUrl('http://example.com:80/').port).toBe('');
    expect(vetUrl('https://8.8.8.8:443/').hostname).toBe('8.8.8.8');
  });

  it('refuses https→http on a redirect but allows http→https and relative hops', () => {
    expect(() => vetUrl('http://example.com/', new URL('https://example.com/'))).toThrow(/https→http/);
    expect(() => vetUrl('http://example.com/', new URL('https://example.com/'))).not.toThrow(UnsafeTargetError);
    expect(vetUrl('https://example.com/', new URL('http://example.com/')).protocol).toBe('https:');
    expect(vetUrl('/x', new URL('https://example.com/a')).href).toBe('https://example.com/x');
    expect(() => vetUrl('http://10.0.0.1/', new URL('http://example.com/'))).toThrow(SafeFetchError);
    expect(() => vetUrl('http://example.com:8080/', new URL('http://example.com/'))).toThrow(/port/);
  });
});

describe('assertSafeTarget', () => {
  it.each([
    ['http://intranet/', 'single_label'], ['http://localhost/', 'single_label'], ['http://localhost./', 'single_label'],
    ['ftp://example.com/', 'scheme'], ['http://example.com:8080/', 'port'], ['https://a:b@example.com/', 'credentials'],
    ['http://10.0.0.1/', 'address'], ['http://[::1]/', 'address'], ['http://2130706433/', 'address'], ['::', 'invalid_url'],
  ])('throws UnsafeTargetError for %s (%s)', (u, reason) => {
    const e = (() => { try { assertSafeTarget(u); } catch (err) { return err; } })();
    expect(e).toBeInstanceOf(UnsafeTargetError);
    expect((e as UnsafeTargetError).reason).toBe(reason);
  });

  it.each(['https://shop.example.com/p/1?x=y', 'http://bestbuy.com/', 'https://8.8.8.8/', 'http://example.com:80/'])(
    'accepts %s', (u) => expect(() => assertSafeTarget(u)).not.toThrow());
});

describe('isGlobalOrLan (v0.20: the SearXNG client only)', () => {
  it.each(['8.8.8.8', '10.0.0.20', '172.16.5.5', '192.168.1.10', '127.0.0.1', '100.64.1.1', '::1', 'fd12:3456::1', '2606:4700::1111'])('allows %s', (ip) => {
    expect(isGlobalOrLan(ip)).toBe(true);
  });
  it.each(['169.254.169.254', 'fe80::1', 'fd00:ec2::254', '0.0.0.0', '0.1.2.3', '::', '::ffff:10.0.0.1', '::ffff:169.254.169.254',
    '::10.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '2002:a9fe:a9fe::1', '2001::1', '224.0.0.1', 'ff02::1', 'fe80::1%eth0', 'nope'])('refuses %s', (ip) => {
    expect(isGlobalOrLan(ip)).toBe(false);
  });
});

describe('credentialsFor / isPushHost (S1b, v0.8 N1)', () => {
  const u = (s: string) => new URL(s);
  const all = { authorization: 'Bearer k', 'x-api-key': 'k', 'crypto-key': 'p256ecdsa=x' };
  const vapid = { authorization: 'vapid t=jwt, k=pub', 'crypto-key': 'p256ecdsa=x', 'x-api-key': 'k' };
  const for1 = (s: string, c: Record<string, string>) => credentialsFor(u(s), u(s), c);

  it.each(['https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/responses'])(
    'AI host %s gets authorization + x-api-key, never crypto-key', (s) => {
      expect(for1(s, all)).toEqual({ authorization: 'Bearer k', 'x-api-key': 'k' });
    });

  it.each(['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://web.push.apple.com/QK', 'https://wns2-by3p.notify.windows.com/w/?token=x'])(
    'push host %s gets vapid auth + crypto-key only', (s) => {
      expect(for1(s, vapid)).toEqual({ authorization: 'vapid t=jwt, k=pub', 'crypto-key': 'p256ecdsa=x' });
      expect(for1(s, { authorization: 'VAPID t=a, k=b' })).toEqual({ authorization: 'VAPID t=a, k=b' });
    });

  it('v0.20: api.search.brave.com gets only x-subscription-token; no other host ever does', () => {
    const c = { 'x-subscription-token': 'bk', authorization: 'Bearer k', 'x-api-key': 'k' };
    expect(for1('https://api.search.brave.com/res/v1/web/search?q=x', c)).toEqual({ 'x-subscription-token': 'bk' });
    for (const s of ['https://api.anthropic.com/v1/messages', 'https://fcm.googleapis.com/fcm/send/a', 'https://api.search.brave.com.evil.test/',
      'https://search.brave.com/', 'http://api.search.brave.com/', 'https://api.search.brave.com:8443/']) {
      expect(for1(s, { 'x-subscription-token': 'bk' })).toEqual({});
    }
    expect(credentialsFor(u('https://evil.test/'), u('https://api.search.brave.com/'), { 'x-subscription-token': 'bk' })).toEqual({});
  });

  it('drops a non-vapid authorization to a push host', () => {
    expect(for1('https://fcm.googleapis.com/fcm/send/abc', { authorization: 'Bearer k' })).toEqual({});
    expect(for1('https://fcm.googleapis.com/fcm/send/abc', { authorization: 'WebPush jwt' })).toEqual({});
    expect(for1('https://fcm.googleapis.com/fcm/send/abc', { authorization: 'vapidt=x' })).toEqual({});
  });

  it.each(['http://api.anthropic.com/', 'https://api.anthropic.com.evil.test/', 'https://evil.api.openai.com/',
    'https://anthropic.com/', 'https://example.com/', 'https://api.openai.com:8443/', 'https://api.bestbuy.com/v1/x',
    'https://api.ebay.com/buy', 'http://fcm.googleapis.com/', 'https://fcm.googleapis.com:8443/',
    'https://evilpush.apple.com.attacker.tld/', 'https://evilpush.apple.com/', 'https://push.apple.com/',
    'https://x.notify.windows.com.attacker.tld/', 'https://notify.windows.com/'])('%s gets no credentials', (s) => {
    expect(for1(s, all)).toEqual({});
    expect(for1(s, vapid)).toEqual({});
  });

  it('drops credentials on a cross-origin hop, even to another allowlisted host', () => {
    const first = u('https://api.openai.com/v1/responses');
    expect(credentialsFor(u('https://api.openai.com/v1/models'), first, all)).toEqual({ authorization: 'Bearer k', 'x-api-key': 'k' });
    expect(credentialsFor(u('https://api.anthropic.com/v1/messages'), first, all)).toEqual({});
    expect(credentialsFor(u('https://web.push.apple.com/x'), u('https://fcm.googleapis.com/x'), vapid)).toEqual({});
  });

  it.each([
    ['https://fcm.googleapis.com/fcm/send/abc', true], ['https://a.b.push.apple.com/x', true],
    ['https://db5p.notify.windows.com/w/', true], ['https://updates.push.services.mozilla.com/', true],
    ['http://fcm.googleapis.com/', false], ['https://fcm.googleapis.com:444/', false], ['https://u:p@fcm.googleapis.com/', false],
    ['https://evilpush.apple.com.attacker.tld/', false], ['https://push.apple.com/', false], ['https://apple.com/', false],
    ['https://fcm.googleapis.com.evil/', false], ['not a url', false],
  ])('isPushHost(%s) = %s', (s, ok) => expect(isPushHost(s)).toBe(ok));
});

describe('createLookup', () => {
  const fake = (addrs: { address: string; family: number }[]) =>
    createLookup(isGlobalUnicast, (_h, _o, cb) => cb(null, addrs));
  const call = (lookup: ReturnType<typeof createLookup>, opts: { all?: boolean; family?: number }) =>
    new Promise<unknown>((resolve, reject) =>
      lookup('shop.example', opts, (err, address, family) => (err ? reject(err) : resolve(opts.all ? address : [address, family]))));

  it('rejects a name that resolves to a mix of public and private addresses', async () => {
    const lookup = fake([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]);
    await expect(call(lookup, { all: true })).rejects.toBeInstanceOf(SafeFetchError);
    await expect(call(lookup, {})).rejects.toBeInstanceOf(SafeFetchError);
  });

  it('rejects when a private v6 rides along with a public v4, even if only v4 was asked for', async () => {
    const lookup = fake([{ address: '93.184.216.34', family: 4 }, { address: 'fd00::1', family: 6 }]);
    await expect(call(lookup, { family: 4 })).rejects.toBeInstanceOf(SafeFetchError);
  });

  it('rejects an empty answer', async () => {
    await expect(call(fake([]), { all: true })).rejects.toBeInstanceOf(SafeFetchError);
  });

  it('returns only the vetted addresses, in the shape asked for', async () => {
    const addrs = [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }];
    await expect(call(fake(addrs), { all: true })).resolves.toEqual(addrs);
    await expect(call(fake(addrs), {})).resolves.toEqual(['93.184.216.34', 4]);
    await expect(call(fake(addrs), { family: 6 })).resolves.toEqual(['2606:2800:220:1::1', 6]);
  });

  it('passes resolver errors through', async () => {
    const lookup = createLookup(isGlobalUnicast, (_h, _o, cb) => cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }), []));
    await expect(call(lookup, { all: true })).rejects.toThrow('ENOTFOUND');
  });
});

describe('safeFetch (real policy, no network needed)', () => {
  it('the real Agent rejects loopback at DNS vetting even when URL vetting is bypassed', async () => {
    const e = await failure(undiciFetch('http://localhost/', { dispatcher: getVettedDispatcher() }));
    expect((e as { cause?: unknown }).cause).toBeInstanceOf(UnsafeTargetError);
  });

  it.each(['http://127.0.0.1/', 'http://2130706433/', 'http://example.com:8080/', 'http://u:p@example.com/'])(
    'rejects %s before connecting', async (u) => {
      await expect(safeFetch(u)).rejects.toBeInstanceOf(UnsafeTargetError);
    });

  it.each([{ timeoutMs: 0 }, { timeoutMs: -1 }, { timeoutMs: Number.NaN }])('rejects bad option %o', async (o) => {
    expect((await failure(safeFetch('https://example.com/', o))).reason).toBe('bad_option');
  });

  it('rejects a bad maxBytes', async () => {
    await expect(safeFetch('https://example.com/', { maxBytes: -1 })).rejects.toBeInstanceOf(SafeFetchError);
  });
});

describe('safeFetch against local servers (test seam: loopback allowed, any port)', () => {
  let server: Server;
  let base: string;
  const seen: IncomingMessage['headers'][] = [];
  let hits = 0;
  const loopbackOnly = (ip: string) => ip === '127.0.0.1' || isGlobalUnicast(ip);
  const sf = _createSafeFetch({ vet: loopbackOnly, anyPort: true }, 300);

  const routes: Record<string, (req: IncomingMessage, res: ServerResponse) => void> = {
    '/ok': (_q, r) => r.end('hello'),
    '/echo': (q, r) => { seen.push(q.headers); r.end('ok'); },
    '/to-private': (_q, r) => r.writeHead(302, { location: 'http://10.0.0.1/' }).end(),
    '/to-metadata': (_q, r) => r.writeHead(301, { location: 'http://169.254.169.254/latest/meta-data/' }).end(),
    '/gzip-ok': (_q, r) => r.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(Buffer.from('a'.repeat(1000)))),
    '/bomb': (_q, r) => r.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(Buffer.alloc(3 * 1024 * 1024))),
    '/br-bomb': (_q, r) => r.writeHead(200, { 'content-encoding': 'br' }).end(brotliCompressSync(Buffer.alloc(3 * 1024 * 1024))),
    '/br-ok': (_q, r) => r.writeHead(200, { 'content-encoding': 'br' }).end(brotliCompressSync(Buffer.from('b'.repeat(1000)))),
    '/big': (_q, r) => r.end(Buffer.alloc(2 * 1024 * 1024 + 1)),
    '/hang': () => {},
    '/drip': (_q, r) => { r.writeHead(200); r.flushHeaders(); },
    '/hit': (_q, r) => { hits++; r.end('hit'); },
    '/ai-redirect': (_q, r) => r.writeHead(302, { location: `${base}/hit` }).end(),
    '/post303': (_q, r) => r.writeHead(303, { location: '/method' }).end(),
    '/method': (q, r) => r.end(q.method),
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]!;
      const hop = /^\/r\/(\d+)$/.exec(path);
      if (hop) {
        const n = Number(hop[1]);
        return void res.writeHead(302, { location: n > 1 ? `/r/${n - 1}` : '/ok' }).end();
      }
      (routes[path] ?? ((_q, r) => r.writeHead(404).end()))(req, res);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

  it('the raw vetted dispatcher refuses non-global IP literals without connecting', async () => {
    hits = 0;
    for (const target of [`${base}/hit`, 'https://10.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/']) {
      const e = await failure(undiciFetch(target, { dispatcher: getVettedDispatcher() }));
      expect((e as { cause?: unknown }).cause).toBeInstanceOf(UnsafeTargetError);
    }
    expect(hits).toBe(0);
  });

  it('push credentials are dropped on a non-https push URL (live path; positive cases are unit-tested)', async () => {
    seen.length = 0;
    const port = Number(new URL(base).port);
    const push = _createSafeFetch({
      vet: loopbackOnly,
      anyPort: true,
      resolve: (_h, _o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]),
    }, 300);
    // http + test port, so credentialsFor (https, default port) must refuse: proves the live path drops them.
    await push(`http://fcm.googleapis.com:${port}/echo`, { headers: { authorization: 'vapid t=a, k=b', 'crypto-key': 'c' }, redirect: 'error' });
    expect(seen[0]!.authorization).toBeUndefined();
    expect(seen[0]!['crypto-key']).toBeUndefined();
  });

  it('fetches a plain body', async () => {
    const res = await sf(`${base}/ok`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello');
  });

  it('follows up to 3 redirects and refuses the 4th', async () => {
    expect(await (await sf(`${base}/r/3`)).text()).toBe('hello');
    await expect(sf(`${base}/r/4`)).rejects.toThrow(/too many redirects/);
  });

  it('the one-hop variant returns a 3xx with its Location instead of following it', async () => {
    hits = 0;
    const once = _createSafeFetch({ vet: loopbackOnly, anyPort: true }, 300, false);
    const res = await once(`${base}/ai-redirect`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${base}/hit`);
    expect(hits).toBe(0);
  });

  it.each(['/to-private', '/to-metadata'])('refuses redirect %s', async (p) => {
    await expect(sf(`${base}${p}`)).rejects.toBeInstanceOf(UnsafeTargetError);
  });

  it("redirect:'error' rejects any 3xx without following it", async () => {
    const e = await failure(sf(`${base}/to-private?token=SECRET123`, { redirect: 'error' }));
    expect(e).toBeInstanceOf(SafeFetchError);
    expect(e).not.toBeInstanceOf(UnsafeTargetError);
    expect(e.reason).toBe('redirect');
    expect(e.message).not.toContain('SECRET123');
    expect(await (await sf(`${base}/ok`, { redirect: 'error' })).text()).toBe('hello');
  });

  it('turns POST into GET on 303', async () => {
    expect(await (await sf(`${base}/post303`, { method: 'POST', body: 'x' })).text()).toBe('GET');
  });

  it('strips cookie/authorization/proxy-authorization/host and pins the UA', async () => {
    seen.length = 0;
    await sf(`${base}/echo`, {
      headers: {
        Cookie: 'a=b', authorization: 'Bearer x', 'X-Api-Key': 'k', 'Proxy-Authorization': 'Basic y', Host: 'evil.test',
        'User-Agent': 'me', accept: 'text/html',
      },
      redirect: 'error',
    });
    const h = seen[0]!;
    expect(h.cookie).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(h['x-api-key']).toBeUndefined();
    expect(h['proxy-authorization']).toBeUndefined();
    expect(h.host).toBe(new URL(base).host);
    expect(h['user-agent']).toBe('Pricekin/0.1 (+self-hosted price tracker)');
    expect(h.accept).toBe('text/html');
  });

  it('decodes gzip and drops the now-wrong encoding headers', async () => {
    const res = await sf(`${base}/gzip-ok`);
    expect(await res.text()).toBe('a'.repeat(1000));
    expect(res.headers.get('content-encoding')).toBeNull();
  });

  it('aborts a gzip bomb at the 2 MB decoded cap', async () => {
    await expect(sf(`${base}/bomb`)).rejects.toThrow(/exceeds 2097152 bytes/);
  });

  it('v0.21: with the page Accept-Encoding, decodes brotli and caps a brotli bomb on decoded bytes (maxBytes)', async () => {
    const headers = { 'accept-encoding': 'gzip, deflate, br' };
    expect(await (await sf(`${base}/br-ok`, { headers })).text()).toBe('b'.repeat(1000));
    await expect(sf(`${base}/br-bomb`, { headers })).rejects.toThrow(/exceeds 2097152 bytes/);
    await expect(sf(`${base}/bomb`, { headers, maxBytes: 1024 * 1024 })).rejects.toThrow(/exceeds 1048576 bytes/);
  });

  it('caps plain bodies too, and honours maxBytes', async () => {
    await expect(sf(`${base}/big`)).rejects.toThrow(/exceeds/);
    await expect(sf(`${base}/ok`, { maxBytes: 4 })).rejects.toThrow(/exceeds 4 bytes/);
  });

  it("refuses credential headers without redirect:'error', before any request", async () => {
    seen.length = 0;
    for (const h of [{ authorization: 'Bearer x' }, { 'X-API-KEY': 'k' }] as Record<string, string>[]) {
      expect((await failure(sf(`${base}/echo`, { headers: h }))).reason).toBe('bad_option');
    }
    expect(seen).toEqual([]);
  });

  it('attack: a fake api.openai.com that 302s to 127.0.0.1 never gets a second request', async () => {
    const port = Number(new URL(base).port);
    const fake = _createSafeFetch({
      vet: loopbackOnly,
      anyPort: true,
      resolve: (host, _o, cb) => (host === 'api.openai.com' ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(new Error('ENOTFOUND'), [])),
    }, 300);
    hits = 0;
    const e = await failure(fake(`http://api.openai.com:${port}/ai-redirect`, { headers: { authorization: 'Bearer k' }, redirect: 'error' }));
    expect(e.reason).toBe('redirect');
    expect(hits).toBe(0);
  });

  it('times out a server that never answers', async () => {
    const t = Date.now();
    expect((await failure(sf(`${base}/hang`))).reason).toBe('timeout');
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('honours a per-call timeoutMs', async () => {
    const t = Date.now();
    const e = await failure(sf(`${base}/hang`, { timeoutMs: 50 }));
    expect(e.message).toContain('50 ms');
    expect(Date.now() - t).toBeLessThan(250);
  });

  it('times out a body that never finishes (budget covers the body)', async () => {
    expect((await failure(sf(`${base}/drip`))).reason).toBe('timeout');
  });

  it('honours the caller signal', async () => {
    const ac = new AbortController();
    const p = sf(`${base}/hang`, { signal: ac.signal });
    ac.abort();
    expect((await failure(p)).reason).toBe('aborted');
  });

  it('never leaks query strings or header values in errors (S1b)', async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const dead = (closed.address() as AddressInfo).port;
    await new Promise((r) => closed.close(r));
    const msgs = [
      (await failure(sf(`${base}/hang?token=SECRET123`))).message,
      (await failure(sf(`${base}/bomb?token=SECRET123`))).message,
      (await failure(sf(`${base}/ok?token=SECRET123`, { headers: { 'x-thing': 'SECRET123\r\nx: y' } }))).message,
      (await failure(sf(`http://127.0.0.1:${dead}/x?token=SECRET123`, { headers: { authorization: 'SECRET123' }, redirect: 'error' }))).message,
      (await failure(safeFetch('http://10.0.0.1/?token=SECRET123'))).message,
      (await failure(safeFetch('http://intranet/?token=SECRET123'))).message,
    ];
    for (const m of msgs) expect(m).not.toContain('SECRET123');
    expect(msgs[3]).toBe(`request failed (ECONNREFUSED): http://127.0.0.1:${dead}/x`);
  });

  it('returns a null body for HEAD', async () => {
    const res = await sf(`${base}/ok`, { method: 'HEAD' });
    expect(res.body).toBeNull();
  });
});
