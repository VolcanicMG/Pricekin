// Flow 3: no text overflows its box with the longest real strings at 320 px (Definition of done).
import { expect, test } from '@playwright/test';
import { apiFromPage, noOverflow, seedUser, signIn, sql, uniq } from './lib';

test.use({ viewport: { width: 320, height: 640 } });

// Max lengths from the schema/H10, with no spaces (worst case for wrapping) and some wide glyphs.
const LONG_WORD = 'W'.repeat(80);
const longTitle = `${'Ｗ'.repeat(40)}${'M'.repeat(160)} ${'x'.repeat(99)}`.slice(0, 300);
const longNotes = `${'https://shop.example.com/' + 'a'.repeat(400)} ${'lorem '.repeat(260)}`.slice(0, 2000);

test('longest strings at 320 px: wishlist, item, group, notifications, account, admin settings', async ({ page }) => {
  const id = uniq();
  const email = `${'e'.repeat(60)}-${id}@${'d'.repeat(60)}.invalid`;
  const { userId, token } = seedUser(LONG_WORD, email);
  // Admin pages too (v0.13 two-factor panel). Enrolled, so an earlier spec's 'admins' policy doesn't gate it.
  sql(`update users set role = 'admin', totp_enabled = true where id = '${userId}'`);
  const groupId = sql(`insert into groups (name, created_by) values ('${'Ǥ'.repeat(100)}', '${userId}') returning id`).split('\n')[0];
  sql(`insert into group_members (group_id, user_id, role) values ('${groupId}', '${userId}', 'admin')`);
  const itemId = sql(
    `insert into items (owner_id, title, notes, url) values ('${userId}', '${longTitle}', '${longNotes}', 'https://shop.example.com/${'p'.repeat(1500)}') returning id`,
  ).split('\n')[0];
  sql(`insert into item_groups (item_id, group_id) values ('${itemId}', '${groupId}')`);
  // Today, so the long title and occasion render in the visible calendar month.
  const occId = sql(`insert into occasions (owner_id, name, on_date) values ('${userId}', '${'Birthday'.repeat(12)}', current_date) returning id`).split('\n')[0];
  sql(`update items set occasion_id = '${occId}' where id = '${itemId}'`);
  // Someone else's long-titled item in the group, so All items renders a row with claim actions.
  const { userId: other } = seedUser(`${'Ö'.repeat(40)}${'N'.repeat(40)}`);
  sql(`insert into group_members (group_id, user_id) values ('${groupId}', '${other}')`);
  const otherItem = sql(`insert into items (owner_id, title, notes) values ('${other}', '${longTitle}', '${longNotes}') returning id`).split('\n')[0];
  sql(`insert into item_groups (item_id, group_id) values ('${otherItem}', '${groupId}')`);

  sql(`insert into saved_searches (user_id, q, max_cents) values ('${userId}', '${'q'.repeat(200)}', 999999999)`);
  await signIn(page, token);

  for (const path of ['/gifts?view=calendar', '/gifts?view=mine', `/gifts?view=groups&group=${groupId}`, '/gifts?view=shopping', '/notifications', '/account', '/saved-searches', '/tracking', '/admin/settings']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await test.step(`no overflow on ${path}`, () => noOverflow(page));
  }
  await page.goto(`/gifts?view=groups&group=${groupId}`);
  await page.getByRole('button', { name: 'All items' }).click();
  await expect(page.getByRole('button', { name: "I'll get it" })).toBeVisible();
  await test.step('no overflow on Groups → All items', () => noOverflow(page));
  // The long strings were actually rendered somewhere (guards against an empty page passing).
  await page.goto('/gifts?view=mine');
  expect((await apiFromPage(page, 'GET', '/api/me')).status).toBe(200);
  await expect(page.getByRole('main')).toContainText(longTitle.slice(0, 20));
});

test('longest strings at 320 px: a member’s gift controls (v0.12), and a stale claim reloads the card', async ({ page }) => {
  const { userId: viewer, token } = seedUser(LONG_WORD, `${'v'.repeat(60)}-${uniq()}@e2e.invalid`);
  const { userId: owner } = seedUser(`${'Ö'.repeat(40)}${'N'.repeat(40)}`);
  const { userId: rival } = seedUser();
  const groupId = sql(`insert into groups (name, created_by) values ('${'Ǥ'.repeat(100)}', '${owner}') returning id`).split('\n')[0];
  for (const u of [owner, viewer, rival]) sql(`insert into group_members (group_id, user_id) values ('${groupId}', '${u}')`);
  const titles = ['A', 'B', 'C'].map((k) => `${longTitle.slice(0, 296)} ${k}`);
  const ids = titles.map((t) => sql(`insert into items (owner_id, title, notes) values ('${owner}', '${t}', '${longNotes}') returning id`).split('\n')[0]!);
  for (const id of ids) sql(`insert into item_groups (item_id, group_id) values ('${id}', '${groupId}')`);
  await signIn(page, token);
  await page.goto(`/gifts?view=groups&group=${groupId}`);
  const card = (n: number) => page.getByRole('article', { name: titles[n] });

  await card(0).getByRole('button', { name: 'Start a group gift' }).click();
  await expect(card(0).getByLabel('Goal amount')).toBeVisible();
  await card(1).getByRole('button', { name: "I'll get it" }).click();
  await card(1).getByRole('button', { name: 'Turn into a group gift' }).click();
  await expect(card(1).getByLabel('Goal amount')).toBeVisible();
  await test.step('no overflow with both goal forms open', () => noOverflow(page));

  // Someone reserves C while the viewer's form is open: the server says claim_changed and the card reloads.
  await card(2).getByRole('button', { name: 'Start a group gift' }).click();
  sql(`insert into gift_claims (item_id, mode) values ('${ids[2]}', 'solo')`);
  sql(`insert into grabs (item_id, mode, user_id) values ('${ids[2]}', 'solo', '${rival}')`);
  await card(2).getByLabel('Goal amount').fill('50');
  await card(2).getByRole('button', { name: 'Start group gift' }).click();
  await expect(card(2)).toContainText('Someone just changed this gift.');
  await expect(card(2)).toContainText('Reserved');
  await test.step('no overflow with the claim_changed message', () => noOverflow(page));
});
