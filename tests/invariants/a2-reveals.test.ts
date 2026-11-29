// A2: the owner learns only display_name_snapshot of grabbers who accepted. Declines, withdrawals
// and grabber counts never show; responses are identical regardless of how many grabbed.
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { type Actor, type Json, api, grab, group, has, item, missing, user } from '../helpers/api';

afterAll(() => pool.end());

const ROUTES = ['POST /api/items/x/reveal', 'GET /api/reveals?mine', 'POST /api/reveals/x/answer'];
/** Owner reads OwnerRevealView here (lead, v0.5). */
const ownerView = (owner: Actor, itemId: string) => api('GET', `/api/items/${itemId}/reveal`, { as: owner });
const norm = (t: string, ids: string[]) =>
  ids
    .reduce((s, id, i) => s.replaceAll(id, `<id${i}>`), t)
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<ts>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>');

async function setup(grabbers: number) {
  const owner = await user();
  const gs: Actor[] = [];
  for (let i = 0; i < 3; i++) gs.push(await user({ name: `Grabber ${i} ${owner.id.slice(0, 6)}` }));
  const g = await group(owner, gs);
  const id = await item(owner, { groups: [g] });
  for (const [n, x] of gs.slice(0, grabbers).entries()) await grab(id, x, n ? { intent: 'join_group', amountCents: 500 } : { intent: 'start_group', amountCents: 500, targetCents: 10000 });
  return { owner, gs, g, id };
}

async function requestIdFor(as: Actor, itemId: string): Promise<string> {
  const r = await api('GET', '/api/reveals?mine', { as });
  const rows: Json[] = Array.isArray(r.json) ? r.json : (r.json?.requests ?? r.json?.items ?? []);
  const row = rows.find((x) => x.item?.id === itemId);
  if (!row) throw new Error(`no reveal request for ${itemId} visible to grabber: ${r.text}`);
  return row.id;
}

describe('A2 reveals', () => {
  it.skipIf(missing(...ROUTES))('requesting a reveal answers identically for 0, 1 and N grabbers (incl. the 30-day repeat)', async () => {
    const first: string[] = [];
    const repeat: string[] = [];
    for (const n of [0, 1, 3]) {
      const w = await setup(n);
      const ids = [w.id, w.g, w.owner.id, ...w.gs.map((x) => x.id)];
      const r1 = await api('POST', `/api/items/${w.id}/reveal`, { as: w.owner, body: {} });
      const r2 = await api('POST', `/api/items/${w.id}/reveal`, { as: w.owner, body: {} });
      first.push(`${r1.status} ${norm(r1.text, ids)}`);
      repeat.push(`${r2.status} ${norm(r2.text, ids)}`);
    }
    expect(new Set(first).size).toBe(1);
    expect(new Set(repeat).size).toBe(1);
    expect(Number(first[0]!.slice(0, 3))).toBeLessThan(300);
    expect(Number(repeat[0]!.slice(0, 3))).toBeGreaterThanOrEqual(400); // ≤1 per item per 30 d
  });

  it.skipIf(missing(...ROUTES))('declines are invisible; accepts show only the snapshot name; withdraw removes it', async () => {
    const w = await setup(3);
    const [acc, dec, silent] = w.gs as [Actor, Actor, Actor];
    expect((await api('POST', `/api/items/${w.id}/reveal`, { as: w.owner, body: {} })).status).toBeLessThan(300);
    const reqId = await requestIdFor(acc, w.id);
    const hasView = has('GET', `/api/items/${w.id}/reveal`);
    const owner = async () => {
      const parts = [await api('GET', '/api/notifications', { as: w.owner }), await api('GET', `/api/items/${w.id}`, { as: w.owner })];
      if (hasView) parts.push(await ownerView(w.owner, w.id));
      return parts.map((p) => `${p.status} ${p.text}`).join('\n');
    };

    const before = await owner();
    expect((await api('POST', `/api/reveals/${reqId}/answer`, { as: dec, body: { answer: 'declined' } })).status).toBeLessThan(300);
    expect(await owner()).toBe(before); // a decline changes nothing the owner can see

    expect((await api('POST', `/api/reveals/${reqId}/answer`, { as: acc, body: { answer: 'accepted' } })).status).toBeLessThan(300);
    const afterAccept = await owner();
    expect(afterAccept).toContain(acc.displayName);
    for (const hidden of [dec.displayName, silent.displayName, dec.id, silent.id, acc.id]) expect(afterAccept).not.toContain(hidden);
    if (hasView) {
      const v = (await ownerView(w.owner, w.id)).json;
      expect(Object.keys(v).sort()).toEqual(['accepted', 'createdAt', 'requestId']);
      expect(v.accepted).toEqual([{ displayName: acc.displayName }]);
    }

    expect((await api('POST', `/api/reveals/${reqId}/withdraw`, { as: acc })).status).toBeLessThan(300);
    if (hasView) expect((await ownerView(w.owner, w.id)).json.accepted).toEqual([]);
  });

  it.skipIf(missing(...ROUTES))('the owner gets at most one reveal_answered per request (v0.10), however many accept or re-accept', async () => {
    const w = await setup(3);
    expect((await api('POST', `/api/items/${w.id}/reveal`, { as: w.owner, body: {} })).status).toBeLessThan(300);
    const reqId = await requestIdFor(w.gs[0]!, w.id);
    const answer = (as: Actor, a: string) => api('POST', `/api/reveals/${reqId}/answer`, { as, body: { answer: a } });
    await answer(w.gs[0]!, 'accepted');
    await answer(w.gs[1]!, 'accepted');
    await api('POST', `/api/reveals/${reqId}/withdraw`, { as: w.gs[0]! });
    await answer(w.gs[0]!, 'accepted');
    await answer(w.gs[2]!, 'declined');
    const n = await query(`select 1 from notifications where user_id = $1 and kind = 'reveal_answered'`, [w.owner.id]);
    expect(n).toHaveLength(1);
  });

  it.skipIf(missing(...ROUTES))('a non-grabber cannot answer (404) and grabbers never learn who else answered', async () => {
    const w = await setup(2);
    const outsider = await user();
    await api('POST', `/api/items/${w.id}/reveal`, { as: w.owner, body: {} });
    const reqId = await requestIdFor(w.gs[0]!, w.id);
    expect((await api('POST', `/api/reveals/${reqId}/answer`, { as: outsider, body: { answer: 'accepted' } })).status).toBe(404);
    await api('POST', `/api/reveals/${reqId}/answer`, { as: w.gs[1]!, body: { answer: 'declined' } });
    const view = await api('GET', '/api/reveals?mine', { as: w.gs[0]! });
    expect(view.text).not.toContain('declined');
  });
});
