// A1: owner-facing JSON is identical for 0, 1 and N grabs. A3: owner actions behave the same
// regardless of grabs (responses, timing class, never blocked by grab-row locks). A7: product
// stats and notifications carry nothing grab-derived to the owner.
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { type Actor, api, deepKeys, grab, group, has, item, median, missing, product, user } from '../helpers/api';

afterAll(() => pool.end());

// v0.12: the gift type and goal are giver-side too, so `mode`/`targetCents` must never reach the owner.
const GRAB_KEYS = /^(claim|contributors?|funded|myGrab|grab\w*|grabbed|grabber\w*|reserved|bought|viewer|amountCents|mode|targetCents|gift\w*|watch(ers|ing|Count))$/;

/** Every owner-facing GET that could leak, for one owner/item/group/product. Missing routes are left out. */
function ownerReads(itemId: string, groupId: string, productId: string): string[] {
  return [
    '/api/items?owner=me',
    `/api/items/${itemId}`,
    `/api/items?group=${groupId}`,
    '/api/notifications',
    '/api/occasions',
    '/api/watches',
    '/api/groups',
    `/api/groups/${groupId}`,
    `/api/products/${productId}`,
    `/api/products/${productId}/history?days=365`,
    '/api/me',
    // v0.16 gifts hub: the calendar (own items' "for" dates, archive dates, sale seasons) and the reveal/budget reads.
    `/api/gifts/calendar?from=${addDays(-40)}&to=${addDays(360)}`,
    '/api/reveals?asked',
    '/api/reveals?mine',
    '/api/budgets',
    // v0.26: manual entries (private, never grab-derived).
    '/api/manual',
  ].filter((p) => has('GET', p));
}

/** Today ± `n` days as `YYYY-MM-DD` (UTC). */
function addDays(n: number): string {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}

async function snapshot(owner: Actor, paths: string[]) {
  const out: Record<string, string> = {};
  for (const p of paths) {
    const r = await api('GET', p, { as: owner });
    out[p] = `${r.status} ${r.text}`;
  }
  return out;
}

describe('A1 owner reads are identical for 0, 1, N grabs', () => {
  for (const mode of ['solo', 'group'] as const) {
    it.skipIf(missing('GET /api/items?owner=me', 'GET /api/items/x'))(`${mode} item: byte-identical owner JSON as grabs arrive and get bought`, async () => {
      const owner = await user();
      const grabbers = [await user(), await user(), await user()];
      const g = await group(owner, grabbers);
      const id = await item(owner, { groups: [g] });
      const { productId } = await product({ createdBy: grabbers[0] });
      await query('update items set product_id = $2 where id = $1', [id, productId]);
      // An occasion so the item shows on the owner's calendar (for date + archive date).
      const [o] = await query<{ id: string }>(`insert into occasions (owner_id, name, on_date) values ($1, 'Birthday', current_date + 60) returning id`, [owner.id]);
      await query('update items set occasion_id = $2 where id = $1', [id, o!.id]);
      // v0.26: the owner's own price estimate is in the snapshot too (owner → givers only).
      await query("update items set price_cents = 1999, price_store = 'Market', price_updated_at = now() where id = $1", [id]);
      // An explicit watch by the owner so /api/watches has a row whose stats could leak.
      await query('insert into watches (user_id, product_id, target_price_cents) values ($1, $2, 1000)', [owner.id, productId]);
      const paths = ownerReads(id, g, productId);

      const zero = await snapshot(owner, paths);
      await grab(id, grabbers[0]!, mode === 'group' ? { intent: 'start_group', amountCents: 2500, targetCents: 10000, note: 'from QA 1' } : { note: 'from QA 1' });
      const one = await snapshot(owner, paths);
      if (mode === 'group') {
        await grab(id, grabbers[1]!, { intent: 'join_group', amountCents: 5000, note: 'from QA 2' });
        await grab(id, grabbers[2]!, { intent: 'join_group', amountCents: 2500, state: 'bought' });
      } else {
        // Solo allows one grab: flip it to bought instead.
        if (has('PATCH', `/api/items/${id}/grab`)) await api('PATCH', `/api/items/${id}/grab`, { as: grabbers[0], body: { state: 'bought' } });
        else await query(`update grabs set state = 'bought', updated_at = now() where item_id = $1`, [id]);
      }
      const many = await snapshot(owner, paths);

      expect(one).toEqual(zero);
      expect(many).toEqual(zero);
      for (const [path, text] of Object.entries(zero)) {
        const body = JSON.parse(text.slice(text.indexOf(' ') + 1) || 'null');
        expect(deepKeys(body).filter((k) => GRAB_KEYS.test(k))).toEqual([]);
        // Group member lists name everyone by design (access model); elsewhere a grabber's name is a leak.
        if (!path.startsWith('/api/groups')) for (const gb of grabbers) expect(text).not.toContain(gb.displayName);
      }
    });
  }

  it.skipIf(missing('GET /api/items?owner=me', 'GET /api/items/x'))('v0.12: byte-identical owner JSON when a group gift is started or a reservation converted', async () => {
    const owner = await user();
    const [a, b, c] = [await user(), await user(), await user()];
    const g = await group(owner, [a, b, c]);
    const started = await item(owner, { groups: [g] });
    const converted = await item(owner, { groups: [g] });
    const { productId } = await product();
    const paths = [...new Set([...ownerReads(started, g, productId), ...ownerReads(converted, g, productId)])];
    const zero = await snapshot(owner, paths);

    await grab(started, a, { intent: 'start_group', targetCents: 20000, amountCents: 5000, note: 'started it' });
    await grab(converted, b, { note: 'solo first' });
    const one = await snapshot(owner, paths);
    const conv = await api('PATCH', `/api/items/${converted}/grab`, { as: b, body: { targetCents: 9000, amountCents: 3000 } });
    expect(conv.status).toBe(200);
    await grab(converted, c, { intent: 'join_group', amountCents: 6000 });
    await api('PATCH', `/api/items/${converted}/grab`, { as: c, body: { state: 'bought' } });
    const after = await snapshot(owner, paths);

    expect(one).toEqual(zero);
    expect(after).toEqual(zero);
    for (const text of Object.values(zero)) {
      const body = JSON.parse(text.slice(text.indexOf(' ') + 1) || 'null');
      expect(deepKeys(body).filter((k) => GRAB_KEYS.test(k))).toEqual([]);
    }
  });

  it.skipIf(missing('GET /api/items?owner=me'))('owner list is ordered by created_at, id (A10)', async () => {
    const owner = await user();
    const ids = [await item(owner), await item(owner), await item(owner)];
    const r = await api('GET', '/api/items?owner=me', { as: owner });
    const list: { id: string }[] = Array.isArray(r.json) ? r.json : r.json?.items;
    const rows = await query<{ id: string }>('select id from items where id = any($1) order by created_at, id', [ids]);
    expect(list.map((x) => x.id)).toEqual(rows.map((x) => x.id));
  });
});

/** Replaces everything that legitimately differs between fixtures (ids, names, timestamps). */
function norm(text: string, ids: string[]): string {
  let t = text;
  for (const [i, id] of ids.entries()) t = t.replaceAll(id, `<id${i}>`);
  return t
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<ts>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
    .replace(/Item [\w-]+|G [\w-]+|QA \d+/g, '<name>');
}

type World = { owner: Actor; grabbers: Actor[]; g: string; id: string };
async function world(grabs: number, mode: 'solo' | 'group' = 'group'): Promise<World> {
  const owner = await user({ stepUp: true });
  const grabbers = [await user(), await user(), await user()];
  const g = await group(owner, grabbers);
  const id = await item(owner, { groups: [g] });
  for (const [n, gb] of grabbers.slice(0, mode === 'solo' ? Math.min(grabs, 1) : grabs).entries())
    await grab(id, gb, mode === 'solo' ? {} : n ? { intent: 'join_group', amountCents: 1000 } : { intent: 'start_group', amountCents: 1000, targetCents: 10000 });
  return { owner, grabbers, g, id };
}
const ids = (w: World) => [w.id, w.g, w.owner.id, ...w.grabbers.map((x) => x.id)];

describe('A3 owner actions are identical regardless of grabs', () => {
  const ACTIONS: { name: string; needs: string[]; run: (w: World) => Promise<{ status: number; text: string }> }[] = [
    { name: 'PATCH item', needs: ['PATCH /api/items/x'], run: (w) => api('PATCH', `/api/items/${w.id}`, { as: w.owner, body: { notes: 'updated by owner' } }) },
    { name: 'unshare item (groupIds: [])', needs: ['PATCH /api/items/x'], run: (w) => api('PATCH', `/api/items/${w.id}`, { as: w.owner, body: { groupIds: [] } }) },
    { name: 'DELETE item (soft)', needs: ['DELETE /api/items/x'], run: (w) => api('DELETE', `/api/items/${w.id}`, { as: w.owner }) },
    { name: 'leave group', needs: ['DELETE /api/groups/x/members/me'], run: (w) => api('DELETE', `/api/groups/${w.g}/members/me`, { as: w.owner }) },
    { name: 'DELETE group', needs: ['DELETE /api/groups/x'], run: (w) => api('DELETE', `/api/groups/${w.g}`, { as: w.owner }) },
    { name: 'DELETE /api/me (anonymize)', needs: ['DELETE /api/me'], run: (w) => api('DELETE', '/api/me', { as: w.owner, body: {} }) },
  ];

  for (const a of ACTIONS) {
    it.skipIf(missing(...a.needs))(`${a.name}: same status + body for 0/1/N grabs; grabs persist`, async () => {
      const out: string[] = [];
      for (const n of [0, 1, 3]) {
        const w = await world(n);
        const r = await a.run(w);
        out.push(`${r.status} ${norm(r.text, ids(w))}`);
        const [{ c }] = (await query<{ c: string }>('select count(*) as c from grabs where item_id = $1', [w.id])) as [{ c: string }];
        expect(Number(c)).toBe(n); // existing grabs persist (soft delete, unshare, leave)
      }
      expect(out[1]).toBe(out[0]);
      expect(out[2]).toBe(out[0]);
      expect(Number(out[0]!.slice(0, 3))).toBeLessThan(300);
    });
  }

  it.skipIf(missing('PATCH /api/items/x'))('timing class: |Δp50| < 5 ms across 0/1/N grabs (PATCH item)', async () => {
    const ws = [await world(0), await world(1), await world(3)];
    const samples: number[][] = [[], [], []];
    for (let i = 0; i < 25; i++)
      for (const [k, w] of ws.entries()) samples[k]!.push((await api('PATCH', `/api/items/${w.id}`, { as: w.owner, body: { notes: `n${i}` } })).ms);
    const p50 = samples.map(median);
    expect(Math.abs(p50[1]! - p50[0]!)).toBeLessThan(5);
    expect(Math.abs(p50[2]! - p50[0]!)).toBeLessThan(5);
  });

  // A3 (v0.5): grab transactions take FOR KEY SHARE on the item; owner writes must never wait on them or on grab rows.
  const LOCKS = [
    ['a grab row FOR UPDATE', 'select 1 from grabs where item_id = $1 for update'],
    ['an open grab transaction (item FOR KEY SHARE)', 'select 1 from items where id = $1 for key share'],
    ['a gift claim FOR UPDATE (v0.12)', 'select 1 from gift_claims where item_id = $1 for update'],
  ] as const;
  // v0.12: an un-grab without a grab (the owner, or a member who has none) must 404 before taking any lock,
  // or its latency would reveal a giver's open claim transaction.
  const CALLS: { name: string; needs: string; status: (s: number) => boolean; run: (w: World) => Promise<{ status: number }> }[] = [
    { name: 'PATCH item', needs: 'PATCH /api/items/x', status: (s) => s < 300, run: (w) => api('PATCH', `/api/items/${w.id}`, { as: w.owner, body: { notes: 'x' } }) },
    { name: 'DELETE item', needs: 'DELETE /api/items/x', status: (s) => s < 300, run: (w) => api('DELETE', `/api/items/${w.id}`, { as: w.owner }) },
    { name: 'owner DELETE grab', needs: 'DELETE /api/items/x/grab', status: (s) => s === 404, run: (w) => api('DELETE', `/api/items/${w.id}/grab`, { as: w.owner }) },
    { name: 'non-grabber DELETE grab', needs: 'DELETE /api/items/x/grab', status: (s) => s === 404, run: (w) => api('DELETE', `/api/items/${w.id}/grab`, { as: w.grabbers[2] }) },
  ];
  for (const call of CALLS)
    for (const [what, sql] of LOCKS)
      it.skipIf(missing(call.needs))(`${call.name} never waits on ${what}`, async () => {
        const w = await world(1);
        const c = await pool.connect();
        try {
          await c.query('begin');
          await c.query(sql, [w.id]);
          const timeout = new Promise<'blocked'>((r) => setTimeout(() => r('blocked'), 2000));
          const r = await Promise.race([call.run(w), timeout]);
          expect(r).not.toBe('blocked');
          if (r !== 'blocked') expect(call.status(r.status)).toBe(true);
        } finally {
          await c.query('rollback');
          c.release();
        }
      });

  it.skipIf(missing('POST /api/items'))('items are soft-deleted only; the owner can never set a gift type or goal (v0.12)', async () => {
    const owner = await user();
    const id = await item(owner);
    for (const extra of [{ mode: 'group' }, { targetCents: 5000 }]) {
      expect((await api('POST', '/api/items', { as: owner, body: { title: 'x', ...extra } })).status).toBe(400);
      if (has('PATCH', `/api/items/${id}`)) expect((await api('PATCH', `/api/items/${id}`, { as: owner, body: extra })).status).toBe(400);
    }
    if (has('DELETE', `/api/items/${id}`)) {
      await api('DELETE', `/api/items/${id}`, { as: owner });
      const [row] = await query<{ status: string }>('select status from items where id = $1', [id]);
      expect(row?.status).toBe('removed');
    }
  });
});

describe('A7 product stats carry no watcher/grab counts', () => {
  it.skipIf(missing('GET /api/products/x'))('product page is identical whether 0 or N others watch / grab it', async () => {
    const viewer = await user();
    const { productId } = await product();
    const before = await api('GET', `/api/products/${productId}`, { as: viewer });
    for (let i = 0; i < 3; i++) {
      const o = await user();
      await query('insert into watches (user_id, product_id) values ($1, $2)', [o.id, productId]);
      const id = await item(o, { groups: [await group(o, [viewer])] });
      await query('update items set product_id = $2 where id = $1', [id, productId]);
    }
    const after = await api('GET', `/api/products/${productId}`, { as: viewer });
    expect(after.status).toBe(200);
    expect(after.text).toBe(before.text);
  });
});
