import 'server-only';
import type { Db } from '@/lib/db';
import type { InviteRow } from '@/lib/types';

// Other roles' seams (lead, v0.5): local shims until platform/catalog merge; then re-export the real ones.

/** catalog `@/lib/ingest/cleanUrl` (R1). Shim: no stripping. */
export const cleanUrl = (url: string): { url: string; stripped: boolean } => ({ url, stripped: false });

/** catalog `@/lib/ingest/track`. Shim: unavailable (the track job retries, then parks). */
export const trackUrl = async (url: string, userId: string): Promise<{ productId: string; listingId: string }> => {
  void url;
  void userId;
  throw new Error('trackUrl: catalog not merged yet');
};

/** platform `@/lib/auth/invites`. Shim: no-op. */
export const revokeInvitesBy = async (by: { createdBy: string; groupId?: string }, db?: Db): Promise<void> => {
  void by;
  void db;
};

/** platform `@/lib/auth/invites` (MintInvite). Shim: unavailable. */
export const mintInvite = async (
  i: { kind: 'account' | 'group'; groupId: string | null; createdBy: string; email?: string | null; maxUses?: number; ttlDays?: number },
  db?: Db,
): Promise<{ token: string; row: InviteRow }> => {
  void i;
  void db;
  throw new Error('mintInvite: platform not merged yet');
};
