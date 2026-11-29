// Dev-only DTO fixtures (NEXT_PUBLIC_FIXTURES=1). Each domain file exports a route table.
import { ApiFailure } from '../api';
import type { FixtureRoute } from './types';
import { routes as platform } from './platform';
import { routes as catalog } from './catalog';
import { routes as wishlist } from './wishlist';

const ALL: FixtureRoute[] = [...platform, ...catalog, ...wishlist];

/** Resolves a fixture by method + path regex; unknown routes 404 like the real API. */
export async function fixture(method: string, path: string, body: unknown): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 120));
  const [pathname, search = ''] = path.split('?');
  // Screenshot states (sessionStorage pk-fixture-mode): admin GETs need step-up / lists are empty / GETs fail.
  const mode = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem('pk-fixture-mode');
  if (method === 'GET' && mode === 'stepup' && pathname!.startsWith('/api/admin/')) throw new ApiFailure('step_up_required', 'Step-up required.', 403);
  if (method === 'GET' && mode === 'error' && pathname !== '/api/notifications') throw new ApiFailure('internal', 'The server hit an error. Try again in a moment.', 500);
  for (const r of ALL) {
    if (r.method !== method) continue;
    const m = r.path.exec(pathname!);
    if (!m) continue;
    const out = await r.handle({ params: m.groups ?? {}, query: new URLSearchParams(search), body });
    if (method === 'GET' && mode === 'empty') {
      if (Array.isArray(out)) return [];
      if (out && typeof out === 'object' && 'results' in out) return { ...out, results: [] };
      if (out && typeof out === 'object' && 'rows' in out) return { ...out, rows: [], nextCursor: null };
    }
    return out;
  }
  throw new ApiFailure('not_found', 'Not found.', 404);
}
