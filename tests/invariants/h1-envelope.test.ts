// H1: every route handler goes through route(); no server actions; GET handlers are side-effect free.
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { APP_DIR, ROOT, api, apiRouteFiles, concrete, exportedMethods, patternOf, user, walk } from '../helpers/api';

afterAll(() => pool.end());

const rel = (f: string) => relative(ROOT, f);
const NEXT_CONFIG_EXPORTS = new Set(['dynamic', 'dynamicParams', 'revalidate', 'fetchCache', 'runtime', 'preferredRegion', 'maxDuration']);
// Next metadata file conventions that compile to route handlers outside route().
const METADATA = /(^|[/\\])(sitemap|robots|manifest|icon\d*|apple-icon\d*|opengraph-image\d*|twitter-image\d*)\.(t|j)sx?$/;

describe('H1 route envelope', () => {
  const routeFiles = walk(APP_DIR).filter((f) => /[/\\]route\.(t|j)sx?$/.test(f));

  it('route handlers exist only under src/app/api', () => {
    expect(routeFiles.filter((f) => !f.startsWith(`${APP_DIR}/api/`)).map(rel)).toEqual([]);
  });

  it('every export of every route file is a route()-wrapped method or a Next config const', () => {
    const bad: string[] = [];
    for (const f of routeFiles) {
      const src = readFileSync(f, 'utf8');
      if (/export\s+(\*|\{)/.test(src)) bad.push(`${rel(f)}: re-export (can't prove route() wrapping)`);
      if (/export\s+default\b/.test(src)) bad.push(`${rel(f)}: default export`);
      for (const m of src.matchAll(/export\s+(?:async\s+)?(const|let|var|function|class)\s+(\w+)\s*(=?)\s*([^\n]*)/g)) {
        const [, kind, name, , rhs] = m as unknown as [string, string, string, string, string];
        if (NEXT_CONFIG_EXPORTS.has(name!) && kind === 'const') continue;
        if (kind === 'const' && /^route\(/.test(rhs!.trim())) continue;
        bad.push(`${rel(f)}: export ${name} is not \`export const ${name} = route(...)\``);
      }
    }
    expect(bad).toEqual([]);
  });

  it('no metadata route files read app data (they bypass route())', () => {
    const meta = walk(APP_DIR).filter((f) => METADATA.test(f));
    const bad = meta.filter((f) => /from\s+['"]@\/lib\/(db|auth|wishlist|search|deals|ingest|admin)/.test(readFileSync(f, 'utf8'))).map(rel);
    expect(bad).toEqual([]);
  });

  it("no 'use server' anywhere in src", () => {
    const bad = walk(`${ROOT}/src`)
      .filter((f) => /\.(t|j)sx?$/.test(f))
      .filter((f) => /^\s*['"]use server['"]/m.test(readFileSync(f, 'utf8')))
      .map(rel);
    expect(bad).toEqual([]);
  });

  it('every API response is private, no-store, without ETag/Last-Modified or CORS', async () => {
    const u = await user();
    const bad: string[] = [];
    for (const f of apiRouteFiles()) {
      for (const m of exportedMethods(f).filter((x) => x === 'GET')) {
        const path = concrete(patternOf(f));
        const r = await api(m, path, { as: u });
        if (r.headers.get('cache-control') !== 'private, no-store') bad.push(`${m} ${path}: cache-control=${r.headers.get('cache-control')}`);
        for (const h of ['etag', 'last-modified', 'access-control-allow-origin']) if (r.headers.has(h)) bad.push(`${m} ${path}: ${h}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('GET handlers are side-effect free (no table row counts change)', async () => {
    const admin = await user({ role: 'admin', stepUp: true });
    const member = await user();
    const tables = (await query<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'`)).map(
      (r) => r.t,
    );
    const counts = async () =>
      Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await query<{ c: string }>(`select count(*) as c from "${t}"`))[0]!.c])));
    const before = await counts();
    for (const f of apiRouteFiles())
      for (const as of [member, admin, null])
        if (exportedMethods(f).includes('GET')) await api('GET', concrete(patternOf(f)), { as });
    const after = await counts();
    // sessions/login_throttle may legitimately be touched by last_seen_at UPDATEs, never inserts.
    expect(after).toEqual(before);
  });
});
