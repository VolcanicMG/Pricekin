// H7: nginx strips every inbound Next-internal header. Diffs the names the installed Next actually
// uses (any x-middleware-*/x-nextjs-*/x-invoke-* literal in next/dist) against the template's strip
// list, so a Next upgrade that adds one fails CI instead of silently opening a bypass.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, absent, walk } from '../helpers/api';

// Override to check another checkout's template, e.g. a role branch before it merges.
const TEMPLATE = process.env.QA_NGINX_TEMPLATE ?? join(ROOT, 'deploy/nginx.conf.template');
const NAME = /['"`](x-(?:middleware|nextjs|invoke)-[a-z0-9-]+)['"`]/gi;

/** The installed Next's dist dir, resolved the way Node would (hoisted, symlinked or nested installs). */
const NEXT_DIST = join(dirname(createRequire(join(ROOT, 'package.json')).resolve('next/package.json')), 'dist');

function nextHeaderNames(): string[] {
  const names = new Set<string>();
  for (const f of walk(realpathSync(NEXT_DIST)))
    if (/\.[cm]?js$/.test(f)) for (const m of readFileSync(f, 'utf8').matchAll(NAME)) names.add(m[1]!.toLowerCase());
  return [...names].sort();
}

describe.skipIf(absent(!existsSync(TEMPLATE)))('H7 nginx strips Next-internal headers', () => {
  // Read lazily: describe bodies run even when skipped.
  const conf = existsSync(TEMPLATE) ? readFileSync(TEMPLATE, 'utf8') : '';
  const stripped = new Set([...conf.matchAll(/proxy_set_header\s+(X-[A-Za-z0-9-]+)\s+""\s*;/gi)].map((m) => m[1]!.toLowerCase()));

  it('finds Next header names at all (guards against a broken scan)', () => {
    expect(nextHeaderNames().length, `no x-middleware-*/x-nextjs-* literals under ${NEXT_DIST}`).toBeGreaterThan(5);
  });

  it('every exact Next-internal header name is blanked by proxy_set_header', () => {
    const missing = nextHeaderNames().filter((n) => !n.endsWith('-') && !stripped.has(n));
    expect(missing).toEqual([]);
  });

  it('header-name prefixes (e.g. x-middleware-request-<name>) are handled by a pattern rule in the template', () => {
    // proxy_set_header can't blank a prefix; the template must mention it in a pattern-based rule (map/if/return 400).
    const prefixes = nextHeaderNames().filter((n) => n.endsWith('-'));
    const unhandled = prefixes.filter((p) => !conf.toLowerCase().includes(p.replaceAll('-', '_')) && !conf.toLowerCase().includes(p));
    expect(unhandled).toEqual([]);
  });

  it('also strips X-Forwarded-Host', () => {
    expect(stripped.has('x-forwarded-host')).toBe(true);
  });
});
