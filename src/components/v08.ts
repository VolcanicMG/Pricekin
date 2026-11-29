// ponytail: local shim of main's v0.8 types (types.ts) — delete and import from @/lib/types once `git merge main` lands.
import type { ProductPage, Watch } from '@/lib/types';

export type SavedSearch = { id: string; q: string; maxCents: number | null; aiDiscovery: boolean; lastRunAt: string | null; nextRunAt: string; createdAt: string; matchCount: number };
export type WatchV08 = Watch & { sourceSearchId?: string | null };
export type ProductPageV08 = ProductPage & { externalHistory?: { label: 'camelcamelcamel'; url: string } | null };
export type SearchMatch = { id: string; kind: 'search_match'; payload: { searchId: string; q: string; productId: string; title: string }; createdAt: string; readAt: string | null };
