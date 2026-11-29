import { describe, expect, it } from 'vitest';
import { BlockedError, safeMessage } from './errors';
import { ldJsonBlocks } from './adapters/jsonld';
import { createPoliteFetch, globMatch, parseRobots, robotsAllows, RobotsTooComplex } from './politeFetch';

const time = <T>(f: () => T): number => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

describe('C2-1: robots rules cannot ReDoS', () => {
  it('C2-1: a star-heavy Disallow runs in linear time', () => {
    const rules = parseRobots(`User-agent: *\nDisallow: /${'*a'.repeat(40)}*b`);
    const path = '/' + 'a'.repeat(2000);
    let allowed = true;
    expect(time(() => (allowed = robotsAllows(rules, path)))).toBeLessThan(50);
    expect(allowed).toBe(true);
  });

  it('C2-1: glob semantics (prefix, *, $ anchor)', () => {
    expect(globMatch('/a', '/abc')).toBe(true);
    expect(globMatch('/a$', '/abc')).toBe(false);
    expect(globMatch('/a$', '/a')).toBe(true);
    expect(globMatch('/*.pdf$', '/x/y.pdf')).toBe(true);
    expect(globMatch('/*.pdf$', '/x/y.pdf?z')).toBe(false);
    expect(globMatch('/a*b*c', '/aXXbYYc/tail')).toBe(true);
    expect(globMatch('/a*b*c', '/aXXbYY')).toBe(false);
    expect(globMatch('*', '')).toBe(true);
    expect(globMatch('/x*$', '/xyz')).toBe(true);
  });

  it('C2-1: caps rules at 2000 per group and drops rules over 512 chars', () => {
    const lines = ['User-agent: *', `Disallow: /${'x'.repeat(600)}`, ...Array.from({ length: 2500 }, (_, i) => `Disallow: /p${i}`)];
    const r = parseRobots(lines.join('\n'));
    expect(r.disallow).toHaveLength(2000);
    expect(r.disallow.every((d) => d.length <= 512)).toBe(true);
  });
});

describe('C2-1b: robots decision has a shared step budget', () => {
  const body = 'User-agent: *\n' + Array.from({ length: 2000 }, (_, k) => `Disallow: /*${'a'.repeat(500)}b${k}`).join('\n');
  const path = '/' + 'a'.repeat(4095);

  it('C2-1b: max rule count x pathological rules stays bounded (throws RobotsTooComplex)', () => {
    const rules = parseRobots(body);
    const t = performance.now();
    expect(() => robotsAllows(rules, path)).toThrow(RobotsTooComplex);
    expect(performance.now() - t).toBeLessThan(100);
  });

  it('C2-1b: politeFetch fails closed (blocked) and caches the verdict', async () => {
    const calls: string[] = [];
    const f = createPoliteFetch(
      async (url) => {
        calls.push(url);
        return url.endsWith('robots.txt') ? new Response(body) : new Response('ok');
      },
      { hostIntervalMs: 0 },
    );
    const t = performance.now();
    await expect(f('https://slow.test/' + 'a'.repeat(4095))).rejects.toBeInstanceOf(BlockedError);
    await expect(f('https://slow.test/other')).rejects.toBeInstanceOf(BlockedError);
    expect(performance.now() - t).toBeLessThan(300);
    expect(calls.filter((u) => u.endsWith('robots.txt'))).toHaveLength(1);
    expect(calls.some((u) => !u.endsWith('robots.txt'))).toBe(false);
  });

  it('C2-1b: the budget is shared across rules, not per rule', () => {
    const budget = { steps: 1000 };
    expect(() => {
      for (let i = 0; i < 100; i++) globMatch('/*' + 'a'.repeat(50) + 'b', '/' + 'a'.repeat(200), budget);
    }).toThrow(RobotsTooComplex);
  });
});

describe('L-15: robots 401', () => {
  it('L-15: a 401 robots.txt blocks the origin like a 403', async () => {
    const calls: string[] = [];
    const f = createPoliteFetch(async (url) => {
      calls.push(url);
      return new Response('', { status: url.endsWith('robots.txt') ? 401 : 200 });
    }, { hostIntervalMs: 0 });
    await expect(f('https://auth.test/p')).rejects.toBeInstanceOf(BlockedError);
    expect(calls).toEqual(['https://auth.test/robots.txt']);
  });
});

describe('C2-6: robots hygiene', () => {
  it('C2-6: UA group needs an exact token match, not a substring', () => {
    const r = parseRobots('User-agent: r\nDisallow: /\n\nUser-agent: *\nDisallow: /cart');
    expect(robotsAllows(r, '/p')).toBe(true);
    const me = parseRobots('User-agent: PriceKin\nDisallow: /\n\nUser-agent: *\nDisallow:');
    expect(robotsAllows(me, '/p')).toBe(false);
  });

  it('C2-6: the per-host and robots maps stay bounded', async () => {
    let t = 0;
    const f = createPoliteFetch(async () => new Response('ok'), { hostIntervalMs: 0, now: () => t, sleep: async () => {} });
    for (let i = 0; i < 5200; i++) {
      t++;
      await f(`https://h${i}.test/x`);
    }
    // behavioural check: still works after eviction and a cap-sized run didn't blow up
    expect((await f('https://h1.test/x')).status).toBe(200);
  }, 30000);
});

describe('C2-2: JSON-LD block scan is linear', () => {
  it('C2-2: 250k unterminated "<script " tags reject fast', () => {
    expect(time(() => ldJsonBlocks('<script '.repeat(250_000)))).toBeLessThan(500);
  });
  it('C2-2: 60k unclosed ld+json openers reject fast', () => {
    expect(time(() => ldJsonBlocks('<script type=application/ld+json>'.repeat(60_000)))).toBeLessThan(500);
  });
  it('C2-2: still extracts real blocks, case-insensitively, capped at 30', () => {
    const one = '<SCRIPT TYPE="application/ld+json">{"a":1}</SCRIPT><script>var x=1</script>';
    expect(ldJsonBlocks(one)).toEqual(['{"a":1}']);
    expect(ldJsonBlocks('<script type="application/ld+json">{}</script>'.repeat(50))).toHaveLength(30);
    expect(ldJsonBlocks('<script type="text/plain">{}</script>')).toEqual([]);
  });
});

describe('C2-4: credentials never leak', () => {
  it('C2-4: redacts access_token / client_secret style params', () => {
    const m = safeMessage(new Error('bad https://x.test/cb?access_token=AAA&client_secret=BBB&state=ok; refresh_token=CCC api-key=DDD'));
    expect(m).not.toMatch(/AAA|BBB|CCC|DDD/);
    const m2 = safeMessage(new Error('failed access_token=EEE client_secret=FFF password=GGG'));
    expect(m2).not.toMatch(/EEE|FFF|GGG/);
    expect(m2).toContain('failed');
  });

  it('C2-4: safeMessage strips query strings and redacts credentials', () => {
    const m = safeMessage(new Error('HTTP 500 from https://api.example.com/v1/p.json?show=a&apiKey=SECRET and apikey=SECRET2 Bearer abc.def-1 token=xyz'));
    expect(m).not.toMatch(/SECRET|abc\.def|xyz|show=a/);
    expect(m).toContain('https://api.example.com/v1/p.json');
  });
});
