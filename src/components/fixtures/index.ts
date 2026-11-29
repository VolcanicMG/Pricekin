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
  for (const r of ALL) {
    if (r.method !== method) continue;
    const m = r.path.exec(pathname!);
    if (m) return r.handle({ params: m.groups ?? {}, query: new URLSearchParams(search), body });
  }
  throw new ApiFailure('not_found', 'Not found.', 404);
}
