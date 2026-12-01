// A2 (v0.16): only fellow group members may ask a solo grabber "who's getting this?"; the owner never can.
// Only the asker learns the name, and only on accept; a decline is indistinguishable from no answer.
// The owner's view is byte-identical whatever members ask or answer.
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { type Actor, api, grab, group, has, item, missing, user } from '../helpers/api';

afterAll(() => pool.end());

const ROUTES = ['POST /api/items/x/reveal', 'GET /api/reveals?mine', 'POST /api/reveals/x/answer', 'POST /api/reveals/x/withdraw'];

async function setup(grabbers: number) {
  const owner = await user();
  const gs: Actor[] = [];
  for (let i = 0; i < 3; i++) gs.push(await user({ name: `Grabber ${i} ${owner.id.slice(0, 6)}` }));
  const asker = await user({ name: `Asker ${owner.id.slice(0, 6)}` });
  const g = await group(owner, [...gs, asker]);
  const id = await item(owner, { groups: [g] });
  for (const [n, x] of gs.slice(0, grabbers).entries()) await grab(id, x, n ? { intent: 'join_group', amountCents: 500 } : grabbers > 1 ? { intent: 'start_group', targetCents: 10000 } : {});
  return { owner, gs, asker, g, id };
}

/** Every owner-facing read that could move when members ask or answer. */
async function ownerView(owner: Actor, itemId: string, g: string): Promise<string> {
  const paths = ['/api/items?owner=me', `/api/items/${itemId}`, '/api/notifications', '/api/reveals?mine', '/api/reveals?asked', `/api/items?group=${g}`].filter((p) =>
    has('GET', p),
  );
  const out: string[] = [];
  for (const p of paths) {
    const r = await api('GET', p, { as: owner });
    out.push(`${p} ${r.status} ${r.text}`);
  }
  return out.join('\n');
}

describe('A2 reveals (v0.16)', () => {
  it.skipIf(missing(...ROUTES))('the owner gets the same 404 on every ask path for 0, 1 and N grabbers', async () => {
    const seen = new Set<string>();
    for (const n of [0, 1, 3]) {
      const w = await setup(n);
      const r = await api('POST', `/api/items/${w.id}/reveal`, { as: w.owner, body: {} });
      seen.add(`${r.status} ${r.text}`);
    }
    expect([...seen]).toHaveLength(1);
    expect([...seen][0]!.startsWith('404 ')).toBe(true);

    // Nor can the owner answer or withdraw a member's ask.
    const w = await setup(1);
    const ask = await api('POST', `/api/items/${w.id}/reveal`, { as: w.asker, body: {} });
    expect(ask.status).toBe(201);
    expect((await api('POST', `/api/reveals/${ask.json.requestId}/answer`, { as: w.owner, body: { answer: 'accepted' } })).status).toBe(404);
    expect((await api('POST', `/api/reveals/${ask.json.requestId}/withdraw`, { as: w.owner })).status).toBe(404);
  });

  it.skipIf(missing(...ROUTES))('a member asks, the grabber accepts or declines: the owner’s view stays byte-identical', async () => {
    const w = await setup(1);
    const [grabber] = w.gs as [Actor];
    const before = await ownerView(w.owner, w.id, w.g);
    const ask = await api('POST', `/api/items/${w.id}/reveal`, { as: w.asker, body: {} });
    expect(await ownerView(w.owner, w.id, w.g)).toBe(before);

    await api('POST', `/api/reveals/${ask.json.requestId}/answer`, { as: grabber, body: { answer: 'declined' } });
    expect(await ownerView(w.owner, w.id, w.g)).toBe(before);
    const askerAfterDecline = await api('GET', '/api/reveals?asked', { as: w.asker });
    expect(askerAfterDecline.json[0].revealed).toBeNull();

    await api('POST', `/api/reveals/${ask.json.requestId}/answer`, { as: grabber, body: { answer: 'accepted' } });
    const view = await ownerView(w.owner, w.id, w.g);
    expect(view).toBe(before);
    expect(view).not.toContain(grabber.displayName);
    expect((await api('GET', '/api/reveals?asked', { as: w.asker })).json[0].revealed).toEqual({ displayName: grabber.displayName });

    // Owner notifications never mention reveals.
    expect(await query(`select 1 from notifications where user_id = $1 and kind like 'reveal%'`, [w.owner.id])).toHaveLength(0);
  });

  it.skipIf(missing(...ROUTES))('a decline is indistinguishable from pending to the asker (view and re-ask)', async () => {
    const pendingW = await setup(1);
    const declinedW = await setup(1);
    const norm = (t: string) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<ts>');
    const a = await api('POST', `/api/items/${pendingW.id}/reveal`, { as: pendingW.asker, body: {} });
    const b = await api('POST', `/api/items/${declinedW.id}/reveal`, { as: declinedW.asker, body: {} });
    await api('POST', `/api/reveals/${b.json.requestId}/answer`, { as: declinedW.gs[0]!, body: { answer: 'declined' } });
    const views = [await api('GET', '/api/reveals?asked', { as: pendingW.asker }), await api('GET', '/api/reveals?asked', { as: declinedW.asker })];
    expect(norm(views[0]!.text)).toBe(norm(views[1]!.text));
    const re = [await api('POST', `/api/items/${pendingW.id}/reveal`, { as: pendingW.asker, body: {} }), await api('POST', `/api/items/${declinedW.id}/reveal`, { as: declinedW.asker, body: {} })];
    expect(re.map((r) => `${r.status} ${r.text}`)).toEqual([`429 ${re[0]!.text}`, `429 ${re[0]!.text}`]);
    expect(a.status).toBe(201);
  });

  it.skipIf(missing(...ROUTES))('group gifts can’t be asked about (contributors already see each other)', async () => {
    const w = await setup(1); // a solo reservation, turned into a group gift
    await api('PATCH', `/api/items/${w.id}/grab`, { as: w.gs[0]!, body: { targetCents: 9000 } });
    expect((await api('POST', `/api/items/${w.id}/reveal`, { as: w.asker, body: {} })).status).toBe(409);
  });
});
