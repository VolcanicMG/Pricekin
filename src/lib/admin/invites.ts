import 'server-only';
import { audit } from '@/lib/audit/audit';
import { inviteUrl, mintInvite } from '@/lib/auth/invites';
import { query, tx } from '@/lib/db';
import { notFoundUnless } from '@/lib/http/notFound';
import type { InviteRow } from '@/lib/types';

/** GET /api/admin/invites: account invites, newest first (capped at 200). */
export async function listAccountInvites(): Promise<InviteRow[]> {
  const rows = await query<{
    id: string; email: string | null; created_by: string; creator: string; max_uses: number; uses: number;
    expires_at: Date; created_at: Date; revoked_at: Date | null;
  }>(
    `select encode(i.token_hash, 'hex') as id, i.email, i.created_by, u.display_name as creator, i.max_uses, i.uses,
            i.expires_at, i.created_at, i.revoked_at
       from invites i join users u on u.id = i.created_by
      where i.kind = 'account' order by i.created_at desc limit 200`,
  );
  return rows.map((r) => ({
    id: r.id, kind: 'account', groupId: null, groupName: null, email: r.email, createdBy: { id: r.created_by, displayName: r.creator },
    maxUses: r.max_uses, uses: r.uses, expiresAt: r.expires_at.toISOString(), createdAt: r.created_at.toISOString(), revokedAt: r.revoked_at?.toISOString() ?? null,
  }));
}

/**
 * POST /api/admin/invites (step-up on the route): mints an account invite, audited in the same tx.
 * @returns The row and the one-time `url` (token in the fragment).
 */
export async function mintAccountInvite(
  actorId: string,
  ipPrefix: string,
  o: { email?: string; maxUses?: number; ttlDays?: number },
): Promise<{ invite: InviteRow; url: string }> {
  return tx(async (c) => {
    const { token, row } = await mintInvite({ kind: 'account', groupId: null, createdBy: actorId, email: o.email ?? null, maxUses: o.maxUses, ttlDays: o.ttlDays }, c);
    await audit({ action: 'invite.mint', actorId, ipPrefix, target: row.id, meta: { maxUses: row.maxUses, expiresAt: row.expiresAt, emailBound: !!o.email } }, c);
    return { invite: row, url: inviteUrl(token) };
  });
}

/** DELETE /api/admin/invites/:id (step-up on the route): revokes an unrevoked account invite; 404 otherwise. */
export async function revokeAccountInvite(actorId: string, ipPrefix: string, id: string): Promise<void> {
  notFoundUnless(/^[0-9a-f]{64}$/.test(id));
  await tx(async (c) => {
    const r = await query("update invites set revoked_at = now() where token_hash = decode($1, 'hex') and kind = 'account' and revoked_at is null returning 1", [id], c);
    notFoundUnless(r.length);
    await audit({ action: 'invite.revoke', actorId, ipPrefix, target: id }, c);
  });
}
