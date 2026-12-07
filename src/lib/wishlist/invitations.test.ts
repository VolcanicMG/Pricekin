import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as myInvRoute from '@/app/api/group-invitations/route';
import * as answerRoute from '@/app/api/group-invitations/[id]/route';
import * as groupsRoute from '@/app/api/groups/route';
import * as groupRoute from '@/app/api/groups/[id]/route';
import * as invRoute from '@/app/api/groups/[id]/invitations/route';
import * as cancelRoute from '@/app/api/groups/[id]/invitations/[invitationId]/route';
import * as invitableRoute from '@/app/api/groups/[id]/invitable/route';
import { deleteAccount } from '@/lib/auth/account';
import { pool, query } from '@/lib/db';
import { __resetRateLimitsForTests } from '@/lib/http/rateLimit';
import { updateUser } from '@/lib/admin/users';
import { deleteGroup, joinGroup, removeMember, setMemberRole } from './groups';
import { call, user, type TestUser } from './testkit';

afterAll(() => pool.end());
beforeEach(() => __resetRateLimitsForTests());

/** testkit emails have no dotted domain; give the user one the email validator accepts. */
const emailOf = async (u: TestUser) => {
  const e = `${u.id}@example.test`;
  await query("update users set email = $2 where id = $1 and status <> 'deleted'", [u.id, e]);
  return e;
};
async function group(admin: TestUser, ...members: TestUser[]): Promise<string> {
  const { json } = await call(groupsRoute.POST, admin, { body: { name: 'Fam' } });
  for (const m of members) await joinGroup(m.id, json.id);
  return json.id;
}
const invite = (as: TestUser, gid: string, body: unknown) => call(invRoute.POST, as, { params: { id: gid }, body });
const notes = (u: TestUser) => query<{ payload: { invitationId: string } }>("select payload from notifications where user_id = $1 and kind = 'group_invited'", [u.id]);

describe('v0.28 group invitations', () => {
  it('only group admins invite, list and cancel (404 otherwise); the picker is for instance admins only', async () => {
    const admin = await user('Admin');
    const member = await user('Member');
    const stranger = await user('Stranger');
    const target = await user('Target');
    const gid = await group(admin, member);
    for (const as of [member, stranger]) {
      expect((await invite(as, gid, { email: await emailOf(target) })).status).toBe(404);
      expect((await call(invRoute.GET, as, { params: { id: gid } })).status).toBe(404);
      expect((await call(invitableRoute.GET, as, { params: { id: gid } })).status).toBe(404);
    }
    // a group admin who isn't an instance admin: no user list, and no picking by id
    expect((await call(invitableRoute.GET, admin, { params: { id: gid } })).status).toBe(404);
    expect((await invite(admin, gid, { userId: target.id })).status).toBe(400);
    // an instance admin who doesn't administer this group: still 404
    await query("update users set role = 'admin' where id = $1", [stranger.id]);
    expect((await call(invitableRoute.GET, stranger, { params: { id: gid } })).status).toBe(404);
    // an instance admin who does: active accounts that aren't members or invited
    await query("update users set role = 'admin' where id = $1", [admin.id]);
    const picker = (await call(invitableRoute.GET, admin, { params: { id: gid } })).json as { id: string }[];
    expect(picker.map((u) => u.id)).toContain(target.id);
    expect(picker.map((u) => u.id)).not.toContain(member.id);
    expect((await invite(admin, gid, { userId: target.id })).json).toEqual({ status: 'sent' });
    expect(((await call(invitableRoute.GET, admin, { params: { id: gid } })).json as { id: string }[]).map((u) => u.id)).not.toContain(target.id);

    const inv = (await call(invRoute.GET, admin, { params: { id: gid } })).json as { id: string }[];
    expect((await call(cancelRoute.DELETE, member, { method: 'DELETE', params: { id: gid, invitationId: inv[0]!.id } })).status).toBe(404);
    expect((await call(cancelRoute.DELETE, admin, { method: 'DELETE', params: { id: gid, invitationId: inv[0]!.id } })).status).toBe(204);
    expect(await notes(target)).toEqual([]);
    expect((await call(myInvRoute.GET, target)).json).toEqual([]);
  });

  it('no enumeration: real, unknown, pending, suspended, deleted and member emails answer sent and list identically', async () => {
    const admin = await user('Admin');
    const suspended = await user('S');
    await query("update users set status = 'suspended' where id = $1", [suspended.id]);
    const pending = await user('P');
    await query("update users set status = 'pending' where id = $1", [pending.id]);
    const gone = await user('D');
    const goneEmail = await emailOf(gone);
    await deleteAccount(gone.id, '192.0.2.0/32');
    const real = await user('Real');
    const member = await user('Member');
    const cases: [string, string][] = [
      ['real', await emailOf(real)],
      ['unknown', 'nobody-here@example.test'],
      ['suspended', await emailOf(suspended)],
      ['pending', await emailOf(pending)],
      ['deleted', goneEmail],
      ['member', await emailOf(member)],
    ];
    const answers = new Set<string>();
    const shapes = new Set<string>();
    for (const [, e] of cases) {
      const gid = await group(admin, member); // one group per case so each list holds exactly that email
      for (let i = 0; i < 2; i++) { // a repeat answers the same and adds nothing
        const r = await invite(admin, gid, { email: e });
        answers.add(JSON.stringify([r.status, r.text]));
      }
      const list = (await call(invRoute.GET, admin, { params: { id: gid } })).json as Record<string, unknown>[];
      expect(list).toHaveLength(1);
      expect(list[0]!.email).toBe(e);
      shapes.add(JSON.stringify({ ...list[0], id: 'x', createdAt: 'x', email: 'x' }));
    }
    expect([...answers]).toEqual([JSON.stringify([200, JSON.stringify({ status: 'sent' })])]);
    expect(shapes.size).toBe(1);
    // only the real, non-member account is notified and can see it
    expect(await notes(real)).toHaveLength(1);
    for (const u of [suspended, pending, member]) expect(await notes(u)).toEqual([]);
    expect((await call(myInvRoute.GET, member)).json).toEqual([]);
    const gid = await group(admin);
    expect((await invite(admin, gid, { email: 'not-an-email' })).status).toBe(400);
    expect((await invite(admin, gid, { email: 'a@b.test', extra: 1 })).status).toBe(400);
  });

  it('invite by email (any case) → notified; accept joins; decline leaves nothing; only the invitee can answer', async () => {
    const admin = await user('Admin');
    const friend = await user('Friend');
    const other = await user('Other');
    const gid = await group(admin);
    expect((await invite(admin, gid, { email: (await emailOf(friend)).toUpperCase() })).json).toEqual({ status: 'sent' });
    const [inv] = (await call(invRoute.GET, admin, { params: { id: gid } })).json as { id: string; email: string }[];
    expect(inv!.email).toBe((await emailOf(friend)).toUpperCase());
    const id = inv!.id;
    expect((await notes(friend)).map((n) => n.payload.invitationId)).toEqual([id]);
    expect((await invite(admin, gid, { email: await emailOf(friend) })).json).toEqual({ status: 'sent' }); // already invited: same answer
    expect(await notes(friend)).toHaveLength(1);
    expect((await invite(admin, gid, { email: await emailOf(admin) })).json).toEqual({ status: 'sent' }); // already a member: same answer, inert row
    expect((await call(myInvRoute.GET, admin)).json).toEqual([]);
    const mine = (await call(myInvRoute.GET, friend)).json;
    expect(mine).toEqual([expect.objectContaining({ id, group: { id: gid, name: 'Fam' }, invitedBy: { id: admin.id, displayName: 'Admin' } })]);

    expect((await call(answerRoute.POST, other, { params: { id }, body: { answer: 'accept' } })).status).toBe(404);
    expect((await call(answerRoute.POST, admin, { params: { id }, body: { answer: 'accept' } })).status).toBe(404);
    expect((await call(answerRoute.POST, friend, { params: { id }, body: { answer: 'maybe' } })).status).toBe(400);
    expect((await call(answerRoute.POST, friend, { params: { id }, body: { answer: 'accept' } })).json).toEqual({ groupId: gid });
    expect((await call(groupRoute.GET, friend, { params: { id: gid } })).json.members.map((m: { userId: string }) => m.userId)).toContain(friend.id);
    expect(await notes(friend)).toEqual([]);
    expect(await query("select 1 from notifications where user_id = $1 and kind = 'member_joined'", [admin.id])).toHaveLength(1);
    expect((await call(answerRoute.POST, friend, { params: { id }, body: { answer: 'accept' } })).status).toBe(404); // spent

    await invite(admin, gid, { email: await emailOf(other) });
    const [n2] = await notes(other);
    expect((await call(answerRoute.POST, other, { params: { id: n2!.payload.invitationId }, body: { answer: 'decline' } })).json).toEqual({ groupId: null });
    expect(await query('select 1 from group_members where group_id = $1 and user_id = $2', [gid, other.id])).toEqual([]);
    expect(await query('select 1 from group_invitations where group_id = $1 and user_id is not null', [gid])).toEqual([]);
    // a declined person can be invited again later
    expect((await invite(admin, gid, { email: await emailOf(other) })).json).toEqual({ status: 'sent' });
    expect(await notes(other)).toHaveLength(1);
  });

  it('lookups are on the expensive tier (20/h per user), and account deletion drops invitations', async () => {
    const admin = await user('Admin');
    const gid = await group(admin);
    for (let i = 0; i < 20; i++) expect((await invite(admin, gid, { email: `nobody${i}@example.test` })).status).toBe(200);
    const r = await invite(admin, gid, { email: 'one-more@example.test' });
    expect(r.status).toBe(429);
    __resetRateLimitsForTests();
    const invitee = await user('Invitee');
    await invite(admin, gid, { email: await emailOf(invitee) });
    const other = await user('Other');
    await invite(admin, gid, { email: await emailOf(other) });
    await deleteAccount(invitee.id, '192.0.2.0/32');
    expect(await query('select 1 from group_invitations where user_id = $1', [invitee.id])).toEqual([]);
    expect(await notes(invitee)).toEqual([]);
    // the inviter's account going takes their invitations and the notifications with it
    await deleteAccount(admin.id, '192.0.2.0/32');
    expect(await query('select 1 from group_invitations where invited_by = $1', [admin.id])).toEqual([]);
    expect(await notes(other)).toEqual([]);
  });

  it('stale authority: leaving, removal, demotion, suspension and group deletion drop pending invitations and their notifications', async () => {
    const pending = async (gid: string) => (await query('select 1 from group_invitations where group_id = $1', [gid])).length;
    const setup = async () => {
      const owner = await user('Owner');
      const inviter = await user('Inviter');
      const gid = await group(owner, inviter);
      await setMemberRole(owner.id, gid, inviter.id, 'admin');
      const t1 = await user('T1');
      const t2 = await user('T2');
      expect((await invite(inviter, gid, { email: await emailOf(t1) })).status).toBe(200);
      expect((await invite(owner, gid, { email: await emailOf(t2) })).status).toBe(200);
      expect(await pending(gid)).toBe(2);
      return { owner, inviter, gid, t1, t2 };
    };

    // leaving: only the leaver's invitations go
    let s = await setup();
    const [stale] = await notes(s.t1);
    await removeMember(s.inviter.id, s.gid, s.inviter.id);
    expect(await pending(s.gid)).toBe(1);
    expect(await notes(s.t1)).toEqual([]);
    expect(await notes(s.t2)).toHaveLength(1);
    // a stale Accept from an open inbox is a plain 404 (the UI says it's no longer available)
    expect((await call(answerRoute.POST, s.t1, { params: { id: stale!.payload.invitationId }, body: { answer: 'accept' } })).status).toBe(404);

    // removed by another admin
    s = await setup();
    await removeMember(s.owner.id, s.gid, s.inviter.id);
    expect(await pending(s.gid)).toBe(1);
    expect(await notes(s.t1)).toEqual([]);

    // demoted to member
    s = await setup();
    await setMemberRole(s.owner.id, s.gid, s.inviter.id, 'member');
    expect(await pending(s.gid)).toBe(1);
    expect(await notes(s.t1)).toEqual([]);

    // suspended by an instance admin
    s = await setup();
    const boss = await user('Boss');
    await query("update users set role = 'admin' where id = $1", [boss.id]);
    await updateUser(boss.id, s.inviter.id, { status: 'suspended' }, '192.0.2.0/32');
    expect(await pending(s.gid)).toBe(1);
    expect(await notes(s.t1)).toEqual([]);

    // group deleted
    s = await setup();
    await deleteGroup(s.owner.id, s.gid);
    expect(await pending(s.gid)).toBe(0);
    expect(await notes(s.t1)).toEqual([]);
    expect(await notes(s.t2)).toEqual([]);
  });
});
