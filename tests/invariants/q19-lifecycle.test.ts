// security Q19-1..3: lifecycle effects beyond identical responses.
//  Q19-1 owner price alerts ignore a grabber's fresh listing (A7), until it is 30 days old.
//  Q19-2 leaving/removal revokes a member's group invites; approving a pending account from a
//        revoked invite activates it without joining the group.
//  Q19-3 account deletion: items removed, memberships and saved searches gone, grabbers told, no login.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import type { MintInvite, OnPriceChange, RevokeInvitesBy } from '@/lib/types';
import { type Actor, ROOT, absent, api, grab, group, item, missing, product, user } from '../helpers/api';

afterAll(() => pool.end());

const mod = (p: string) => join(ROOT, 'src/lib', p);
const INVITES = mod('auth/invites.ts');
const ALERTS = mod('alerts/onPriceChange.ts');
const WISHLIST_JOBS = mod('wishlist/jobs.ts');

/** Runs every pending wishlist job in-process (grabber notifications are queued by owner transactions, A3). */
async function drainWishlistJobs(): Promise<void> {
  const { jobs } = (await import(WISHLIST_JOBS)) as { jobs: Record<string, (p: unknown, s: AbortSignal) => Promise<void>> };
  const pending = await query<{ id: string; kind: string; payload: unknown }>(
    'select id, kind, payload from jobs where kind = any($1) and locked_at is null order by id',
    [Object.keys(jobs)],
  );
  for (const j of pending) {
    await jobs[j.kind]!(j.payload, new AbortController().signal);
    await query('delete from jobs where id = $1', [j.id]);
  }
}

describe.skipIf(absent(!existsSync(ALERTS)))('Q19-1 owner price-drop vs a grabber-created listing (A7)', () => {
  it('no price_drop for the owner from a fresh listing another user created; one alert once it is 30 days old', async () => {
    const { onPriceChange } = (await import(ALERTS)) as { onPriceChange: OnPriceChange };
    const [owner, grabber] = [await user(), await user()];
    const { productId, listingId } = await product({ title: 'QA Q19 Blender', cents: 10000, fresh: true, createdBy: grabber });
    await query('insert into watches (user_id, product_id) values ($1, $2)', [owner.id, productId]);
    const drop = { productId, productIds: [productId], listingId, retailer: 'shop.example.com', previousCents: 10000, cents: 5000, inStock: true, observedAt: new Date() };
    const ownerAlerts = async () => query(`select 1 from notifications where user_id = $1 and kind = 'price_drop'`, [owner.id]);

    await onPriceChange(drop);
    expect(await ownerAlerts()).toEqual([]);

    await query(`update listings set created_at = now() - interval '31 days' where id = $1`, [listingId]);
    await onPriceChange({ ...drop, observedAt: new Date() });
    expect(await ownerAlerts()).toHaveLength(1);
  });
});

describe.skipIf(missing('POST /api/invites/redeem', 'POST /api/auth/signup') || absent(!existsSync(INVITES)))('Q19-2 revoked group invites', () => {
  const invites = async () => (await import(INVITES)) as { mintInvite: MintInvite; revokeInvitesBy: RevokeInvitesBy };
  const signup = (token: string, email = `q19-${Date.now()}-${Math.random().toString(36).slice(2)}@test.invalid`) =>
    api('POST', '/api/auth/signup', { body: { email, displayName: 'Q19 Newcomer', password: 'q19 correct horse battery', inviteToken: token }, ip: '192.0.2.190' });

  const LEAVES: [string, string[], (gid: string, g: Actor, other: Actor) => Promise<unknown>][] = [
    ['leaves', ['DELETE /api/groups/x/members/me'], (gid, g) => api('DELETE', `/api/groups/${gid}/members/me`, { as: g })],
    ['is removed', ['DELETE /api/groups/x/members/x'], (gid, g, other) => api('DELETE', `/api/groups/${gid}/members/${g.id}`, { as: other })],
  ];
  for (const [how, needs, act] of LEAVES)
    it.skipIf(missing(...needs))(`a group admin who ${how}: their invite no longer redeems or signs anyone up`, async () => {
      const [g, other, stranger] = [await user(), await user(), await user()];
      const gid = await group(other, []);
      await query(`insert into group_members (group_id, user_id, role) values ($1, $2, 'admin')`, [gid, g.id]);
      const { mintInvite } = await invites();
      const { token } = await mintInvite({ kind: 'group', groupId: gid, createdBy: g.id, maxUses: 5 });

      expect(((await act(gid, g, other)) as { status: number }).status).toBeLessThan(300);

      const redeem = await api('POST', '/api/invites/redeem', { as: stranger, body: { token } });
      expect(redeem.status).toBe(400);
      expect(redeem.json.error.code).toBe('invalid_invite');
      const s = await signup(token);
      expect(s.status).toBe(400);
      expect(s.json.error.code).toBe('invalid_invite');
      expect(await query('select 1 from group_members where group_id = $1 and user_id = $2', [gid, stranger.id])).toEqual([]);
    });

  it.skipIf(missing('PATCH /api/admin/users/x'))('approving a pending account from a since-revoked invite activates it without joining the group', async () => {
    const [g, admin] = [await user(), await user({ role: 'admin', stepUp: true })];
    const gid = await group(g, []);
    const { mintInvite, revokeInvitesBy } = await invites();
    const { token } = await mintInvite({ kind: 'group', groupId: gid, createdBy: g.id });
    const email = `q19-pending-${Date.now()}@test.invalid`;
    expect((await signup(token, email)).status).toBeLessThan(300);
    const [pending] = await query<{ id: string; status: string }>('select id, status from users where email = $1', [email]);
    expect(pending?.status).toBe('pending');

    await revokeInvitesBy({ createdBy: g.id, groupId: gid });
    const r = await api('PATCH', `/api/admin/users/${pending!.id}`, { as: admin, body: { status: 'active' } });
    expect(r.status).toBeLessThan(300);
    expect((await query<{ status: string }>('select status from users where id = $1', [pending!.id]))[0]?.status).toBe('active');
    expect(await query('select 1 from group_members where group_id = $1 and user_id = $2', [gid, pending!.id])).toEqual([]);
  });
});

describe.skipIf(missing('DELETE /api/me'))('Q19-3 account deletion effects', () => {
  it('items removed, memberships + saved searches + sessions gone, grabbers told, cannot log in; their grabs survive', async () => {
    const d = await user({ stepUp: true, name: 'Q19 Leaver' });
    const [friend, grabber] = [await user(), await user()];
    const gid = await group(friend, [d, grabber]);
    const mine = await item(d, { groups: [gid], title: 'Q19 owned item' });
    await grab(mine, grabber);
    const theirs = await item(friend, { groups: [gid] });
    await grab(theirs, d, { intent: 'start_group', amountCents: 500, targetCents: 1000 });
    await query('insert into saved_searches (user_id, q) values ($1, $2)', [d.id, 'q19 leaver search']);

    const r = await api('DELETE', '/api/me', { as: d, body: {} });
    expect(r.status).toBeLessThan(300);
    if (existsSync(WISHLIST_JOBS)) await drainWishlistJobs();

    const [u] = await query<{ status: string; email: string; display_name: string; password_hash: string | null }>(
      'select status, email, display_name, password_hash from users where id = $1',
      [d.id],
    );
    expect(u).toEqual({ status: 'deleted', email: `deleted+${d.id}@invalid`, display_name: 'Former member', password_hash: null });
    expect((await query<{ status: string }>('select status from items where id = $1', [mine]))[0]?.status).toBe('removed');
    expect(await query('select 1 from group_members where user_id = $1', [d.id])).toEqual([]);
    expect(await query('select 1 from saved_searches where user_id = $1', [d.id])).toEqual([]);
    expect(await query('select 1 from sessions where user_id = $1', [d.id])).toEqual([]);
    expect(await query('select 1 from grabs where item_id = $1 and user_id = $2', [theirs, d.id])).toHaveLength(1);

    const told = await query<{ payload: { itemId: string } }>(`select payload from notifications where user_id = $1 and kind = 'item_removed'`, [grabber.id]);
    expect(told.map((n) => n.payload.itemId)).toEqual([mine]);

    expect((await api('GET', '/api/me', { as: d })).status).toBe(401);
    if (!missing('POST /api/auth/login')) {
      const tryLogin = (email: string) => api('POST', '/api/auth/login', { body: { email, password: 'anything at all here' }, ip: '192.0.2.191' });
      expect((await tryLogin(d.email)).status).toBe(401);
      // The anonymized address fails email-format validation; 400 is identical for every malformed address.
      expect([400, 401]).toContain((await tryLogin(`deleted+${d.id}@invalid`)).status);
    }
  });
});
