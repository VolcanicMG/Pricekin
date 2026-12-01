import { afterAll, describe, expect, it } from 'vitest';
import * as budgetRoute from '@/app/api/budgets/[groupId]/route';
import * as budgetsRoute from '@/app/api/budgets/route';
import * as groupsRoute from '@/app/api/groups/route';
import * as memberRoute from '@/app/api/groups/[id]/members/[userId]/route';
import * as itemsRoute from '@/app/api/items/route';
import * as itemRoute from '@/app/api/items/[id]/route';
import { pool, query } from '@/lib/db';
import { joinGroup } from './groups';
import { guessType, refreshItemType, resolveType, setItemTypeIfUnset } from './itemType';
import { call, user } from './testkit';

afterAll(() => pool.end());

describe('item type resolution (v0.16)', () => {
  it('layers: owner > product > rules > ai > null', () => {
    expect(resolveType({ owner: 'books', productCategory: 'tv', title: 'OLED TV' })).toEqual({ type: 'books', source: 'owner' });
    expect(resolveType({ productCategory: 'tv', title: 'a laptop' })).toEqual({ type: 'tv', source: 'product' });
    expect(resolveType({ productCategory: 'Electronics > TVs', title: 'a laptop' })).toEqual({ type: 'laptops', source: 'rules' });
    expect(resolveType({ title: 'Something nice', ai: 'toys' })).toEqual({ type: 'toys', source: 'ai' });
    expect(resolveType({ title: 'Something nice' })).toEqual({ type: null, source: null });
    expect(guessType('Wireless earbuds')).toBe('headphones');
  });

  it('create guesses from the title; the owner overrides; null hands it back; a product outranks rules', async () => {
    const owner = await user();
    const { json: a } = await call(itemsRoute.POST, owner, { body: { title: 'Cast iron skillet' } });
    expect([a.type, a.typeSource]).toEqual(['kitchen', 'rules']);
    const set = await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: a.id }, body: { type: 'other' } });
    expect([set.json.type, set.json.typeSource]).toEqual(['other', 'owner']);
    // The owner's choice survives a title change.
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: a.id }, body: { title: 'Blender' } })).json.type).toBe('other');
    const back = await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: a.id }, body: { type: null } });
    expect([back.json.type, back.json.typeSource]).toEqual(['kitchen', 'rules']);
    expect((await call(itemRoute.PATCH, owner, { method: 'PATCH', params: { id: a.id }, body: { type: 'nope' } })).status).toBe(400);

    const [p] = await query<{ id: string }>(`insert into products (title, category) values ('X', 'toys') returning id`);
    await query('update items set product_id = $2 where id = $1', [a.id, p!.id]);
    await refreshItemType(a.id);
    expect((await call(itemRoute.GET, owner, { params: { id: a.id } })).json).toMatchObject({ type: 'toys', typeSource: 'product' });
  });

  it('setItemTypeIfUnset fills only an unset type', async () => {
    const owner = await user();
    const { json: a } = await call(itemsRoute.POST, owner, { body: { title: 'Something nice' } });
    expect(a.type).toBeNull();
    expect(await setItemTypeIfUnset(a.id, 'toys', 'ai')).toBe(true);
    expect(await setItemTypeIfUnset(a.id, 'books', 'ai')).toBe(false);
    expect((await call(itemRoute.GET, owner, { params: { id: a.id } })).json).toMatchObject({ type: 'toys', typeSource: 'ai' });
  });
});

describe('group budgets (v0.16)', () => {
  it('private per user per group; 404 outside the group; gone when you leave', async () => {
    const a = await user();
    const b = await user();
    const { json: g } = await call(groupsRoute.POST, a, { body: { name: 'Fam' } });
    await joinGroup(b.id, g.id);
    const put = (u: typeof a, body: unknown) => call(budgetRoute.PUT, u, { method: 'PUT', params: { groupId: g.id }, body });
    expect((await put(a, { minCents: 1000, maxCents: 5000 })).json).toEqual({ groupId: g.id, minCents: 1000, maxCents: 5000 });
    expect((await put(a, { minCents: 6000, maxCents: 5000 })).status).toBe(400);
    expect((await call(budgetsRoute.GET, b)).json).toEqual([]);
    expect((await put(await user(), { minCents: 1, maxCents: 2 })).status).toBe(404);
    await put(b, { minCents: null, maxCents: 2000 });
    await call(memberRoute.DELETE, b, { method: 'DELETE', params: { id: g.id, userId: 'me' } });
    expect((await call(budgetsRoute.GET, b)).json).toEqual([]);
    expect((await call(budgetsRoute.GET, a)).json).toHaveLength(1);
  });
});
