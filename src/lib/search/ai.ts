import type { RewriteQuery } from '@/lib/types';

// ponytail: swap to `rewriteQuery` from '@/lib/ai/rewrite' once platform lands it; null falls back to the rule parser.
export const rewriteQuery: RewriteQuery = async () => null;
