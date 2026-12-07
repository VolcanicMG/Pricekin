import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DELETE as userDELETE, PATCH as userPATCH } from '@/app/api/admin/users/[id]/route';
import * as signupRoute from '@/app/api/auth/signup/route';
import * as groupsRoute from '@/app/api/groups/route';
import * as invRoute from '@/app/api/groups/[id]/invitations/route';
import * as itemsRoute from '@/app/api/items/route';
import * as grabRoute from '@/app/api/items/[id]/grab/route';
import * as revealRoute from '@/app/api/items/[id]/reveal/route';
import * as answerRoute from '@/app/api/reveals/[id]/answer/route';
import { mintInvite } from '@/lib/auth/invites';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { joinGroup } from '@/lib/wishlist/groups';
import { call, user, type TestUser } from '@/lib/wishlist/testkit';

afterAll(() => pool.end());
beforeEach(() => __resetRateLimitsForTests());

/** An active instance admin whose session has a fresh step-up (or not). */
async function admin(stepUp = true): Promise<TestUser> {
  const a = await user('Admin');
  await query("update users set role = 'admin' where id = $1", [a.id]);
  if (stepUp) await query('update sessions set step_up_at = now() where user_id = $1', [a.id]);
  return a;
}
const del = (as: TestUser, id: string) => call(userDELETE, as, { method: 'DELETE', params: { id } });
const suspend = (as: TestUser, id: string) => call(userPATCH, as, { method: 'PATCH', params: { id }, body: { status: 'suspended' } });
const email = async (u: TestUser) => {
  const e = `${u.id}@example.test`;
  await query('update users set email = $2 where id = $1', [u.id, e]);
  return e;
};
/** Rows each user-owned table still holds for `id` (the walk in the v0.29 contract amendment). */
async function footprint(id: string) {
  const n = async (sql: string) => Number((await query<{ n: string }>(`select count(*) as n from ${sql}`, [id]))[0]!.n);
  return {
    sessions: await n('sessions where user_id = $1'),
    push: await n('push_subscriptions where user_id = $1'),
    knownPrefixes: await n('known_prefixes where user_id = $1'),
    trackers: await n('listing_trackers where user_id = $1'),
    watches: await n('watches where user_id = $1'),
    occasions: await n('occasions where owner_id = $1'),
    activeItems: await n("items where owner_id = $1 and status <> 'removed'"),
    memberships: await n('group_members where user_id = $1'),
    budgets: await n('group_budgets where user_id = $1'),
    invitations: await n('group_invitations where user_id = $1 or invited_by = $1'),
    liveInvites: await n('invites where created_by = $1 and revoked_at is null'),
    manual: await n('manual_entries where user_id = $1'),
    notifications: await n('notifications where user_id = $1'),
    asks: await n('reveal_requests where asker_id = $1'),
    namedReveals: await n("reveal_requests where grabber_id = $1 and display_name_snapshot <> 'Former member'"),
    grabNotes: await n("grabs where user_id = $1 and (private_note <> '' or note <> '')"),
    asksWaitingOnThem: await n('reveal_requests where grabber_id = $1 and answer is null'),
    birthday: await n('users where id = $1 and (birthday is not null or birthday_shared)'),
    storeLinks: await n('user_store_links where user_id = $1'),
    previews: await n('link_previews where user_id = $1'),
  };
}

/** A victim with data in every user-owned table, plus the people around them. */
async function populated() {
  const victim = await user('Vic');
  const friend = await user('Friend');
  const third = await user('Third');
  const { json: g } = await call(groupsRoute.POST, friend, { body: { name: 'Fam' } });
  await joinGroup(victim.id, g.id);
  await joinGroup(third.id, g.id);
  await query("update group_members set role = 'admin' where group_id = $1 and user_id = $2", [g.id, victim.id]);
  // their own wishlist item, with an occasion
  const [occ] = await query<{ id: string }>("insert into occasions (owner_id, name, on_date) values ($1, 'Birthday', '2027-01-01') returning id", [victim.id]);
  const { json: own } = await call(itemsRoute.POST, victim, { body: { title: 'Kite', groupIds: [g.id], occasionId: occ!.id } });
  // a gift they grabbed (with a private note), whose name a fellow member asked for and they revealed
  const { json: gift } = await call(itemsRoute.POST, friend, { body: { title: 'Bike', groupIds: [g.id] } });
  await call(grabRoute.POST, victim, { params: { id: gift.id }, body: { intent: 'solo' } });
  await query("update grabs set private_note = 'hide it', note = 'see you there' where user_id = $1", [victim.id]);
  const { json: askOfVic } = await call(revealRoute.POST, third, { params: { id: gift.id } });
  await call(answerRoute.POST, victim, { params: { id: askOfVic.requestId }, body: { answer: 'accepted' } });
  // an ask they made of someone else
  const { json: lamp } = await call(itemsRoute.POST, friend, { body: { title: 'Lamp', groupIds: [g.id] } });
  await call(grabRoute.POST, third, { params: { id: lamp.id }, body: { intent: 'solo' } });
  const { json: vicAsk } = await call(revealRoute.POST, victim, { params: { id: lamp.id } });
  // an ask still waiting on them
  const { json: mug } = await call(itemsRoute.POST, friend, { body: { title: 'Mug', groupIds: [g.id] } });
  await call(grabRoute.POST, victim, { params: { id: mug.id }, body: { intent: 'solo' } });
  const { json: waiting } = await call(revealRoute.POST, third, { params: { id: mug.id } });
  // invitations sent and received, a minted group invite, a budget
  await call(invRoute.POST, victim, { params: { id: g.id }, body: { email: 'someone@example.test' } });
  const { json: g2 } = await call(groupsRoute.POST, friend, { body: { name: 'Work' } });
  const vicEmail = await email(victim);
  await call(invRoute.POST, friend, { params: { id: g2.id }, body: { email: vicEmail } });
  // typed with their email where they're already a member: an inert row with no user attached
  await call(invRoute.POST, friend, { params: { id: g.id }, body: { email: vicEmail } });
  await mintInvite({ kind: 'group', groupId: g.id, createdBy: victim.id });
  await query('insert into group_budgets (group_id, user_id, max_cents) values ($1, $2, 5000)', [g.id, victim.id]);
  // catalog and platform rows
  const [p] = await query<{ id: string }>("insert into products (title) values ('Thing') returning id");
  const [l] = await query<{ id: string }>("insert into listings (product_id, retailer, url) values ($1, 'shop.example.com', $2) returning id", [p!.id, `https://shop.example.com/${victim.id}`]);
  await query('insert into listing_trackers (listing_id, user_id) values ($1, $2)', [l!.id, victim.id]);
  await query('insert into watches (user_id, product_id) values ($1, $2)', [victim.id, p!.id]);
  await query("insert into manual_entries (user_id, title) values ($1, 'Shoes')", [victim.id]);
  await query("insert into push_subscriptions (user_id, endpoint, keys) values ($1, $2, '{}')", [victim.id, `https://fcm.googleapis.com/${victim.id}`]);
  await query("insert into known_prefixes (user_id, ip_prefix) values ($1, '192.0.2.0/24')", [victim.id]);
  await query("update users set birthday = '03-04', birthday_shared = true where id = $1", [victim.id]);
  await query('insert into user_store_links (user_id, product_id, listing_id) values ($1, $2, $3)', [victim.id, p!.id, l!.id]);
  await query("insert into link_previews (user_id, url) values ($1, 'https://shop.example.com/x')", [victim.id]);
  return { victim, friend, third, g: g.id as string, own: own.id as string, gift: gift.id as string, vicAsk: vicAsk.requestId as string, waiting: waiting.requestId as string, vicEmail, listing: l!.id };
}

describe('v0.29 admin deletes a user', () => {
  it('deletes a suspended user and everything they own; grabs stay as Former member', async () => {
    const a = await admin();
    const s = await populated();
    const before = await footprint(s.victim.id);
    for (const [k, v] of Object.entries(before)) expect([k, v > 0]).toEqual([k, true]); // the fixture really covers each table

    expect((await suspend(a, s.victim.id)).status).toBe(200);
    expect((await del(a, s.victim.id)).status).toBe(204);

    expect(Object.values(await footprint(s.victim.id)).every((v) => v === 0)).toBe(true);
    const [u] = await query<{ status: string; email: string; display_name: string; password_hash: string | null }>('select status, email, display_name, password_hash from users where id = $1', [s.victim.id]);
    expect(u).toEqual({ status: 'deleted', email: `deleted+${s.victim.id}@invalid`, display_name: 'Former member', password_hash: null });
    // the grab survives for contributors; the shared listing stays in the catalog
    expect(await query('select 1 from grabs where user_id = $1 and item_id = $2', [s.victim.id, s.gift])).toHaveLength(1);
    expect(await query('select 1 from listings where id = $1', [s.listing])).toHaveLength(1);
    // the grabber they asked no longer has that ask in their inbox
    expect(await query("select 1 from notifications where kind = 'reveal_requested' and payload->>'requestId' = $1", [s.vicAsk])).toEqual([]);
    // the ask waiting on them closes unanswered; invitations typed with their email are gone
    expect(await query<{ answer: string }>('select answer from reveal_requests where id = $1', [s.waiting])).toEqual([{ answer: 'declined' }]);
    expect(await query('select 1 from group_invitations where email = $1', [s.vicEmail])).toEqual([]);
    // audited as an admin delete, with the fingerprint that blocks re-registration
    const [row] = await query<{ actor_id: string; meta: { emailFp?: string } }>("select actor_id, meta from audit_log where action = 'user.admin_delete' and target = $1", [s.victim.id]);
    expect(row!.actor_id).toBe(a.id);
    expect(row!.meta.emailFp).toMatch(/^[0-9a-f]+$/);
    // nobody notifies a deleted account afterwards
    await call(itemsRoute.POST, s.friend, { body: { title: 'After', groupIds: [s.g] } });
    expect(await query('select 1 from notifications where user_id = $1', [s.victim.id])).toEqual([]);
    // gone: a second delete is a 404
    expect((await del(a, s.victim.id)).status).toBe(404);
  });

  it('refuses active users (suspend first) and leaves everything intact', async () => {
    const a = await admin();
    const s = await populated();
    const before = await footprint(s.victim.id);
    const r = await del(a, s.victim.id);
    expect(r.status).toBe(409);
    expect(r.json.error.message).toMatch(/suspend the account first/);
    expect(await footprint(s.victim.id)).toEqual(before);
    expect((await query<{ status: string }>('select status from users where id = $1', [s.victim.id]))[0]!.status).toBe('active');
  });

  it('a rejected pending sign-up can then be deleted', async () => {
    const a = await admin();
    const p = await user('Pending');
    await query("update users set status = 'pending' where id = $1", [p.id]);
    expect((await del(a, p.id)).status).toBe(409); // still pending: reject first
    expect((await suspend(a, p.id)).status).toBe(200); // Reject = suspend
    expect((await del(a, p.id)).status).toBe(204);
    expect((await query<{ status: string }>('select status from users where id = $1', [p.id]))[0]!.status).toBe('deleted');
  });

  it('guards: yourself, the owner, members (404), step-up, unknown ids', async () => {
    const a = await admin();
    expect((await del(a, a.id)).status).toBe(409);
    // tests share one DB: hand the owner flag to a fresh admin for this check
    const owner = await admin();
    const prev = await query<{ id: string }>('select id from users where owner');
    await query('update users set owner = (id = $1)', [owner.id]);
    try {
      const r = await del(a, owner.id);
      expect(r.status).toBe(409);
      expect(r.json.error.message).toMatch(/owner/);
    } finally {
      await query('update users set owner = false where id = $1', [owner.id]);
      if (prev[0]) await query('update users set owner = true where id = $1', [prev[0].id]);
    }
    const victim = await user('V');
    await suspend(a, victim.id);
    const member = await user('Member');
    expect((await del(member, victim.id)).status).toBe(404);
    expect((await del(await admin(false), victim.id)).status).toBe(403);
    expect((await del(a, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await del(a, 'not-a-uuid')).status).toBe(404);
    expect((await query<{ status: string }>('select status from users where id = $1', [victim.id]))[0]!.status).toBe('suspended');
  });

  it("the deleted user can't log in and their email can't sign up again", async () => {
    const a = await admin();
    const v = await user('Gone');
    const e = await email(v);
    await suspend(a, v.id);
    expect((await del(a, v.id)).status).toBe(204);
    expect(await query('select 1 from sessions where user_id = $1', [v.id])).toEqual([]);
    expect(await query("select 1 from users where email = $1 and status <> 'deleted'", [e])).toEqual([]);
    // approval mode would create a pending account for a fresh email; this one answers the same but creates nothing
    // restore the exact prior setting: later test files rely on the migrated default
    const prior = await query<{ value: unknown }>("select value from app_settings where key = 'registration_mode'");
    await query("insert into app_settings (key, value) values ('registration_mode', '\"approval\"') on conflict (key) do update set value = excluded.value");
    try {
      const r = await call(signupRoute.POST, null, { body: { email: e, displayName: 'Back', password: 'a long enough password 123' } });
      expect(r.json).toEqual({ status: 'pending' });
      expect(await query("select 1 from users where email = $1 and status <> 'deleted'", [e])).toEqual([]);
    } finally {
      if (prior[0]) await query("update app_settings set value = $1 where key = 'registration_mode'", [JSON.stringify(prior[0].value)]);
      else await query("delete from app_settings where key = 'registration_mode'");
    }
  });
});
