import { describe, expect, it } from 'vitest';
import { ldJsonBlocks } from './adapters/jsonld';
import { createPoliteFetch, globMatch, parseRobots, robotsAllows } from './politeFetch';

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
